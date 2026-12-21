import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRelease, buildIssuePanelAnalysis } from '../src/core/risk-engine.js';
import { buildDeterministicSummary, buildMarkdownReport } from '../src/core/report-builder.js';
import { buildMinimizedEvidence } from '../src/services/gemini-service.js';
import { EVIDENCE_STATUS, GITHUB_STATUS, READINESS_LABELS } from '../src/core/constants.js';

const NOW = new Date('2026-12-20T05:00:00Z');
const PROJECT = { id: '1', key: 'CODE', name: 'CodeZy' };
const VERSION = { id: '10', name: 'v1.0.0', status: 'unreleased', released: false, releaseDate: '2026-12-25' };

function makeIssue(overrides = {}) {
  return {
    id: overrides.id || '100',
    key: overrides.key || 'CODE-1',
    summary: overrides.summary || 'Implement feature',
    issueType: overrides.issueType || 'Story',
    status: overrides.status || 'Done',
    statusCategory: overrides.statusCategory || 'done',
    isResolved: overrides.isResolved ?? true,
    priority: overrides.priority || 'Medium',
    assignee: 'assignee' in overrides ? overrides.assignee : 'Alex',
    dueDate: overrides.dueDate || null,
    labels: overrides.labels || [],
    projectKey: 'CODE',
    fixVersions: [VERSION],
    dependencies: overrides.dependencies || { blockedBy: [], blocks: [], otherLinks: [] },
    url: `https://demo.atlassian.net/browse/${overrides.key || 'CODE-1'}`,
  };
}

function makeGithub(overrides = {}) {
  return {
    status: overrides.status || GITHUB_STATUS.CONNECTED,
    message: overrides.message || 'Connected',
    repo: overrides.repo || 'org/codezy',
    totalRepoPrsScanned: overrides.totalRepoPrsScanned ?? 5,
    pullRequests: overrides.pullRequests || [],
    matchedByIssue: overrides.matchedByIssue || {},
  };
}

describe('deterministic risk-engine', () => {
  it('returns Insufficient Evidence with null score for an empty release', () => {
    const result = analyzeRelease({ project: PROJECT, version: VERSION, issues: [], github: null, now: NOW });
    assert.equal(result.scoring.score, null);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(result.scoring.totalDeduction, 0);
  });

  it('never stamps Ready when GitHub is not connected (0 penalty for missing integration)', () => {
    const issues = [makeIssue({ key: 'CODE-1', labels: ['qa-passed'] })];
    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED, message: 'Not connected' }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.totalDeduction, 0);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_GITHUB_UNAVAILABLE' && u.scoreImpact === 0));
  });

  it('returns Ready (100/100) when all Jira issues are Done and GitHub PRs merged with passing tests', () => {
    const pr = {
      number: 12,
      title: 'CODE-1 release work',
      state: 'merged',
      headRef: 'feat/CODE-1',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/12',
      matchSources: { 'CODE-1': 'branch' },
      review: { status: 'approved', approvedCount: 1, changesRequestedCount: 0, totalReviews: 1 },
      checks: { status: 'success', totalChecks: 2, failedNames: [], passedNames: ['unit-tests'], testCheckNames: ['unit-tests'] },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-1' })],
      github: makeGithub({ pullRequests: [pr], matchedByIssue: { 'CODE-1': [pr] } }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.READY);
    assert.equal(result.scoring.evidenceCoverage, 100);
    assert.equal(result.risks.length, 0);
  });

  it('caps score at 59 and marks At Risk when a confirmed critical issue is unresolved', () => {
    const issues = [
      makeIssue({
        key: 'CODE-9',
        summary: 'Crash on release build',
        priority: 'Highest',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        isResolved: false,
      }),
    ];

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    assert.equal(result.scoring.rawScore, 85); // 100 - 15
    assert.equal(result.scoring.score, 59); // capped by critical blocker
    assert.equal(result.scoring.cappedByCriticalBlocker, true);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.AT_RISK);
    assert.equal(result.riskCounts.critical, 1);
    assert.equal(result.riskCounts.confirmed, 1);
  });

  it('flags failed CI checks, changes requested, and open PRs accurately', () => {
    const pr = {
      number: 7,
      title: 'CODE-2 risky patch',
      state: 'open',
      draft: false,
      headRef: 'fix/CODE-2',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/7',
      matchSources: { 'CODE-2': 'title' },
      review: { status: 'changes_requested', approvedCount: 0, changesRequestedCount: 1, totalReviews: 1 },
      checks: { status: 'failure', totalChecks: 2, failedNames: ['e2e-tests'], passedNames: [], testCheckNames: ['e2e-tests'] },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-2' })],
      github: makeGithub({ pullRequests: [pr], matchedByIssue: { 'CODE-2': [pr] } }),
      now: NOW,
    });

    // 100 - 6 (open PR) - 10 (changes requested) - 15 (failed CI) = 69, capped at 59 due to failed CI critical risk
    assert.equal(result.scoring.rawScore, 69);
    assert.equal(result.scoring.score, 59);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.AT_RISK);
    assert.equal(result.devActivity.failedChecks, 1);
    assert.equal(result.devActivity.openPrs, 1);
    assert.equal(result.devActivity.changesRequestedPrs, 1);
  });

  it('treats blocked dependencies and overdue issues correctly', () => {
    const issues = [
      makeIssue({
        key: 'CODE-3',
        priority: 'Medium',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        isResolved: false,
        assignee: null,
        dueDate: '2026-12-10',
        dependencies: {
          blockedBy: [
            {
              key: 'CORE-99',
              summary: 'API outage',
              status: 'To Do',
              isResolved: false,
              relation: 'is blocked by',
              url: 'https://demo.atlassian.net/browse/CORE-99',
            },
          ],
          blocks: [],
          otherLinks: [],
        },
      }),
    ];

    const result = analyzeRelease({
      project: PROJECT,
      version: { ...VERSION, releaseDate: '2026-12-15' },
      issues,
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    // Deductions: past release date (10) + standard open (3) + unassigned (2) + overdue (6) + blocked (10) = 31 -> 69
    assert.equal(result.scoring.score, 69);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.NEEDS_ATTENTION);
    assert.ok(result.risks.some((r) => r.ruleId === 'BLOCKED_DEPENDENCY'));
    assert.ok(result.risks.some((r) => r.ruleId === 'OVERDUE_ISSUE'));
    assert.ok(result.risks.some((r) => r.ruleId === 'PAST_RELEASE_DATE'));
    assert.ok(result.risks.some((r) => r.ruleId === 'UNASSIGNED_UNRESOLVED_ISSUE'));
  });

  it('records missing PR link as unknown with 0 penalty when GitHub is connected', () => {
    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-55' })],
      github: makeGithub({ pullRequests: [], matchedByIssue: {}, totalRepoPrsScanned: 10 }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 100);
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_NO_LINKED_PR' && u.scoreImpact === 0));
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_MISSING_TEST_EVIDENCE' && u.scoreImpact === 0));
  });

  it('builds focused issue panel analysis scoped to one issue', () => {
    const issue = makeIssue({ key: 'CODE-7', priority: 'High', isResolved: false, status: 'To Do', statusCategory: 'new' });
    const panel = buildIssuePanelAnalysis({
      issue,
      releaseAnalyses: [
        { version: VERSION, scoring: { readinessLabel: READINESS_LABELS.AT_RISK, score: 52 } },
      ],
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
    });

    assert.equal(panel.isTrackedInRelease, true);
    assert.equal(panel.releases[0].releaseReadinessScore, 52);
    assert.ok(panel.risks.some((r) => r.ruleId === 'UNRESOLVED_HIGH_ISSUE'));
    assert.ok(panel.recommendations.length > 0);
  });

  it('includes issue-specific missing-evidence actions once and prevents duplicate recommendations', () => {
    const issue = makeIssue({
      key: 'CODE-8',
      priority: 'Medium',
      isResolved: false,
      status: 'In Progress',
      statusCategory: 'indeterminate',
      assignee: 'Alex',
    });
    const panel = buildIssuePanelAnalysis({
      issue,
      releaseAnalyses: [],
      github: makeGithub({ pullRequests: [], matchedByIssue: {}, totalRepoPrsScanned: 10 }),
    });

    assert.ok(panel.recommendations.some((action) => /include "CODE-8"/i.test(action)));
    assert.equal(
      panel.recommendations.filter((action) => /include "CODE-8"/i.test(action)).length,
      1
    );
  });

  it('retains existing scoring behavior for STRONG open/merged matches', () => {
    const strongOpenPr = {
      number: 41,
      title: 'CODE-10 strong fix',
      state: 'open',
      headRef: 'feat/CODE-10',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/41',
      matchSources: { 'CODE-10': 'branch' },
      matchStrength: { 'CODE-10': 'strong' },
      matchDetails: {
        'CODE-10': {
          primarySource: 'branch',
          sources: ['branch', 'title'],
          strength: 'strong',
          isFork: false,
          authorAssociation: 'MEMBER',
          negated: false,
          prState: 'open',
          merged: false,
        },
      },
      review: { status: 'changes_requested', approvedCount: 0, changesRequestedCount: 1, totalReviews: 1, partialError: false },
      checks: { status: 'failure', totalChecks: 1, failedNames: ['unit-tests'], passedNames: [], pendingNames: [], testCheckNames: ['unit-tests'], partialError: false },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-10' })],
      github: makeGithub({ pullRequests: [strongOpenPr], matchedByIssue: { 'CODE-10': [strongOpenPr] } }),
      now: NOW,
    });

    assert.equal(result.stats.issuesWithLinkedPr, 1);
    assert.equal(result.scoring.evidenceCoverage, 100);
    assert.equal(result.scoring.rawScore, 69); // 100 - 6 - 10 - 15
    assert.equal(result.scoring.score, 59); // capped by FAILED_CI_CHECK critical blocker
    assert.equal(result.scoring.cappedByCriticalBlocker, true);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.AT_RISK);
    assert.equal(result.devActivity.matchedPrCount, 1);
    assert.equal(result.unverifiedPrEvidence.length, 0);
  });

  it('treats MEDIUM matches as provisional (no confirmed coverage, no critical caps, missing evidence preserved)', () => {
    const mediumPr = {
      number: 52,
      title: 'fix code-11',
      state: 'open',
      headRef: 'feat/code-11',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/52',
      matchSources: { 'CODE-11': 'branch' },
      matchStrength: { 'CODE-11': 'medium' },
      matchDetails: {
        'CODE-11': {
          primarySource: 'branch',
          sources: ['branch'],
          strength: 'medium',
          isFork: false,
          authorAssociation: 'MEMBER',
          negated: false,
          prState: 'open',
          merged: false,
        },
      },
      review: { status: 'changes_requested', approvedCount: 0, changesRequestedCount: 1, totalReviews: 1, partialError: false },
      checks: { status: 'failure', totalChecks: 1, failedNames: ['e2e-tests'], passedNames: [], pendingNames: [], testCheckNames: ['e2e-tests'], partialError: false },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-11' })],
      github: makeGithub({ pullRequests: [mediumPr], matchedByIssue: { 'CODE-11': [mediumPr] } }),
      now: NOW,
    });

    assert.equal(result.stats.issuesWithLinkedPr, 0);
    assert.equal(result.scoring.evidenceCoverage, 33); // Jira only (100/3)
    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.cappedByCriticalBlocker, false);
    assert.equal(result.risks.length, 0);
    assert.equal(result.devActivity.matchedPrCount, 0);
    assert.equal(result.devActivity.provisionalPrCount, 1);
    assert.equal(result.unverifiedPrEvidence.length, 1);
    assert.equal(result.unverifiedPrEvidence[0].highestStrength, 'medium');
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_NO_LINKED_PR'));
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_MISSING_TEST_EVIDENCE'));
  });

  it('prevents WEAK matches (fork/negated/body-only) from triggering penalties, coverage, or suppressing missing evidence', () => {
    const weakPr = {
      number: 63,
      title: 'External fork patch mentioning CODE-12',
      state: 'open',
      headRef: 'feat/CODE-12',
      baseRef: 'main',
      isFork: true,
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      url: 'https://github.com/org/codezy/pull/63',
      matchSources: { 'CODE-12': 'branch' },
      matchStrength: { 'CODE-12': 'weak' },
      matchDetails: {
        'CODE-12': {
          primarySource: 'branch',
          sources: ['branch'],
          strength: 'weak',
          isFork: true,
          authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
          negated: false,
          prState: 'open',
          merged: false,
        },
      },
      review: { status: 'changes_requested', approvedCount: 0, changesRequestedCount: 1, totalReviews: 1, partialError: false },
      checks: { status: 'failure', totalChecks: 1, failedNames: ['ci-tests'], passedNames: [], pendingNames: [], testCheckNames: ['ci-tests'], partialError: false },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-12' })],
      github: makeGithub({ pullRequests: [weakPr], matchedByIssue: { 'CODE-12': [weakPr] } }),
      now: NOW,
    });

    assert.equal(result.stats.issuesWithLinkedPr, 0);
    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.cappedByCriticalBlocker, false);
    assert.equal(result.risks.length, 0);
    assert.equal(result.devActivity.failedChecks, 0);
    assert.equal(result.devActivity.openPrs, 0);
    assert.equal(result.devActivity.weakPrCount, 1);
    assert.equal(result.unverifiedPrEvidence.length, 1);
    assert.equal(result.unverifiedPrEvidence[0].highestStrength, 'weak');
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_NO_LINKED_PR'));
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_MISSING_TEST_EVIDENCE'));
  });

  it('excludes closed-unmerged PRs from active PR, review, CI rules, and coverage even if tagged strong', () => {
    const closedPr = {
      number: 74,
      title: 'CODE-13 abandoned attempt',
      state: 'closed',
      mergedAt: null,
      headRef: 'feat/CODE-13',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/74',
      matchSources: { 'CODE-13': 'branch' },
      matchStrength: { 'CODE-13': 'strong' },
      review: { status: 'changes_requested', approvedCount: 0, changesRequestedCount: 1, totalReviews: 1, partialError: false },
      checks: { status: 'failure', totalChecks: 1, failedNames: ['unit-tests'], passedNames: [], pendingNames: [], testCheckNames: ['unit-tests'], partialError: false },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-13' })],
      github: makeGithub({ pullRequests: [closedPr], matchedByIssue: { 'CODE-13': [closedPr] } }),
      now: NOW,
    });

    assert.equal(result.stats.issuesWithLinkedPr, 0);
    assert.equal(result.scoring.score, 100);
    assert.equal(result.risks.length, 0);
    assert.equal(result.devActivity.openPrs, 0);
    assert.equal(result.devActivity.failedChecks, 0);
    assert.equal(result.devActivity.changesRequestedPrs, 0);
    assert.equal(result.devActivity.closedUnmergedPrs, 1);
    assert.equal(result.unverifiedPrEvidence[0].reasons[0], 'closed_unmerged');
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_NO_LINKED_PR'));
  });

  it('preserves M-4 partial-failure and unknown-CI honesty on strong PRs', () => {
    const partialPr = {
      number: 85,
      title: 'CODE-14 partial checks',
      state: 'merged',
      mergedAt: '2026-12-19T12:00:00Z',
      headRef: 'feat/CODE-14',
      baseRef: 'main',
      url: 'https://github.com/org/codezy/pull/85',
      matchSources: { 'CODE-14': 'branch' },
      matchStrength: { 'CODE-14': 'strong' },
      review: { status: 'unknown', approvedCount: 0, changesRequestedCount: 0, totalReviews: 0, partialError: true },
      checks: {
        status: 'success', // even if a caller mis-passed success alongside partialError: true
        partialError: true,
        unavailableSources: ['check_runs'],
        totalChecks: 1,
        failedNames: [],
        passedNames: ['lint'],
        pendingNames: [],
        testCheckNames: ['unit-tests'],
      },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-14' })],
      github: makeGithub({ pullRequests: [partialPr], matchedByIssue: { 'CODE-14': [partialPr] } }),
      now: NOW,
    });

    assert.equal(result.devActivity.passedChecks, 0);
    assert.equal(result.devActivity.unknownChecks, 1);
    assert.equal(result.devActivity.pendingReviews, 0);
    assert.equal(result.devActivity.approvedPrs, 0);
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_CI_STATUS' && /partially unavailable/i.test(u.title)));
    // Partial CI error must not count as verified test evidence
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_MISSING_TEST_EVIDENCE'));
    // Phase 4E gate also blocks Ready when strong PR has CI or review partial errors
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(result.scoring.evidenceStatus, EVIDENCE_STATUS.PARTIAL);
    assert.ok(result.scoring.evidenceGaps.some((g) => g.code === 'UNKNOWN_CI_STATUS'));
    assert.ok(result.scoring.evidenceGaps.some((g) => g.code === 'REVIEW_PARTIAL_ERROR'));
  });
});

function makeStrongMergedPr(number, issueKey, overrides = {}) {
  return {
    number,
    title: `${issueKey} release change`,
    state: 'merged',
    mergedAt: '2026-12-19T12:00:00Z',
    headRef: `feat/${issueKey}`,
    baseRef: 'main',
    url: `https://github.com/org/codezy/pull/${number}`,
    matchSources: { [issueKey]: 'branch' },
    matchStrength: { [issueKey]: 'strong' },
    review: overrides.review || {
      status: 'approved',
      approvedCount: 1,
      changesRequestedCount: 0,
      totalReviews: 1,
      partialError: false,
    },
    checks: overrides.checks || {
      status: 'success',
      totalChecks: 1,
      failedNames: [],
      passedNames: ['unit-tests'],
      pendingNames: [],
      testCheckNames: ['unit-tests'],
      partialError: false,
    },
  };
}

describe('Phase 4E deterministic release readiness evidence gate', () => {
  it('returns score 100 but Insufficient Evidence when all issues are Done with zero strong PRs', () => {
    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [
        makeIssue({ key: 'CODE-101' }),
        makeIssue({ key: 'CODE-102' }),
        makeIssue({ key: 'CODE-103' }),
      ],
      github: makeGithub({ pullRequests: [], matchedByIssue: {}, totalRepoPrsScanned: 12 }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(result.scoring.evidenceStatus, EVIDENCE_STATUS.INSUFFICIENT);
    assert.equal(result.scoring.codePrCoverage, 0);
    assert.equal(result.scoring.requiredCodePrCoverage, 100);
    assert.ok(result.scoring.evidenceGaps.some((g) => g.code === 'INSUFFICIENT_CODE_PR_COVERAGE'));
    assert.ok(result.scoring.evidenceGaps.some((g) => g.code === 'INSUFFICIENT_TEST_EVIDENCE'));
  });

  it('keeps readiness Insufficient Evidence when only medium or only weak PR matches exist', () => {
    const mediumMerged = {
      ...makeStrongMergedPr(201, 'CODE-201'),
      matchStrength: { 'CODE-201': 'medium' },
    };
    const mediumRes = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-201' })],
      github: makeGithub({ pullRequests: [mediumMerged], matchedByIssue: { 'CODE-201': [mediumMerged] } }),
      now: NOW,
    });
    assert.equal(mediumRes.scoring.score, 100);
    assert.equal(mediumRes.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(mediumRes.scoring.codePrCoverage, 0);
    assert.ok(mediumRes.scoring.evidenceGaps.some((g) => g.code === 'PROVISIONAL_PR_MATCHES'));
    assert.ok(mediumRes.scoring.evidenceGaps.some((g) => g.code === 'INSUFFICIENT_CODE_PR_COVERAGE'));

    const weakMerged = {
      ...makeStrongMergedPr(202, 'CODE-202'),
      isFork: true,
      matchStrength: { 'CODE-202': 'weak' },
    };
    const weakRes = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-202' })],
      github: makeGithub({ pullRequests: [weakMerged], matchedByIssue: { 'CODE-202': [weakMerged] } }),
      now: NOW,
    });
    assert.equal(weakRes.scoring.score, 100);
    assert.equal(weakRes.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(weakRes.scoring.codePrCoverage, 0);
    assert.ok(!weakRes.scoring.evidenceGaps.some((g) => g.code === 'PROVISIONAL_PR_MATCHES'));
    assert.ok(weakRes.scoring.evidenceGaps.some((g) => g.code === 'INSUFFICIENT_CODE_PR_COVERAGE'));
  });

  it('blocks Ready when GitHub reports partialFailure, rateLimited, or truncated scans', () => {
    const pr = makeStrongMergedPr(301, 'CODE-301');
    const issues = [makeIssue({ key: 'CODE-301' })];

    const partialRes = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: {
        ...makeGithub({ pullRequests: [pr], matchedByIssue: { 'CODE-301': [pr] } }),
        diagnostics: { partialFailure: true, rateLimited: false, truncated: { prs: false, enrichTargets: false } },
      },
      now: NOW,
    });
    assert.equal(partialRes.scoring.score, 100);
    assert.equal(partialRes.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(partialRes.scoring.evidenceStatus, EVIDENCE_STATUS.PARTIAL);
    assert.ok(partialRes.scoring.evidenceGaps.some((g) => g.code === 'GITHUB_PARTIAL_FAILURE'));

    const rateRes = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: {
        ...makeGithub({ pullRequests: [pr], matchedByIssue: { 'CODE-301': [pr] } }),
        diagnostics: { partialFailure: true, rateLimited: true, truncated: { prs: false, enrichTargets: false } },
      },
      now: NOW,
    });
    assert.equal(rateRes.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.ok(rateRes.scoring.evidenceGaps.some((g) => g.code === 'GITHUB_RATE_LIMITED'));

    const truncRes = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: {
        ...makeGithub({ pullRequests: [pr], matchedByIssue: { 'CODE-301': [pr] } }),
        diagnostics: { partialFailure: false, rateLimited: false, truncated: { prs: true, enrichTargets: true } },
      },
      now: NOW,
    });
    assert.equal(truncRes.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.ok(truncRes.scoring.evidenceGaps.some((g) => g.code === 'GITHUB_PRS_TRUNCATED'));
    assert.ok(truncRes.scoring.evidenceGaps.some((g) => g.code === 'GITHUB_ENRICHMENT_TRUNCATED'));
  });

  it('allows Ready when strong verified evidence is complete despite an unrelated weak PR', () => {
    const strongPr = makeStrongMergedPr(401, 'CODE-401');
    const unrelatedWeakPr = {
      ...makeStrongMergedPr(402, 'CODE-401', {
        checks: {
          status: 'failure',
          totalChecks: 1,
          failedNames: ['fork-lint'],
          passedNames: [],
          pendingNames: [],
          testCheckNames: ['fork-lint'],
          partialError: false,
        },
      }),
      isFork: true,
      matchStrength: { 'CODE-401': 'weak' },
    };

    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-401' })],
      github: makeGithub({
        pullRequests: [strongPr, unrelatedWeakPr],
        matchedByIssue: { 'CODE-401': [strongPr, unrelatedWeakPr] },
      }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 100);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.READY);
    assert.equal(result.scoring.evidenceStatus, EVIDENCE_STATUS.COMPLETE);
    assert.equal(result.scoring.evidenceGaps.length, 0);
    assert.equal(result.devActivity.weakPrCount, 1);
    // Unverified failure must not silently disappear from unknowns or markdown report
    assert.equal(result.unverifiedPrEvidence[0].hasObservedFailure, true);
    assert.ok(result.unknowns.some((u) => u.ruleId === 'UNKNOWN_UNVERIFIED_PR_FAILURE' && u.scoreImpact === 0));

    const md = buildMarkdownReport(result, null);
    assert.match(md, /## Evidence Completeness Gate/);
    assert.match(md, /## Unverified \/ Provisional \/ Closed-Unmerged PR Associations/);
    assert.match(md, /Observed failure:/);
  });

  it('supports pure non-code releases with explicit QA sign-off and blocks without sign-off', () => {
    const signedNonCode = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [
        makeIssue({ key: 'CODE-501', issueType: 'Task', labels: ['docs-only', 'qa-passed'] }),
        makeIssue({ key: 'CODE-502', issueType: 'Story', labels: ['no-code'] }),
      ],
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    assert.equal(signedNonCode.scoring.score, 100);
    assert.equal(signedNonCode.scoring.readinessLabel, READINESS_LABELS.READY);
    assert.equal(signedNonCode.scoring.evidenceStatus, EVIDENCE_STATUS.COMPLETE);
    assert.equal(signedNonCode.scoring.codePrCoverage, null);
    assert.equal(signedNonCode.scoring.nonCodeIssuesCount, 2);
    assert.deepEqual(signedNonCode.scoring.exemptedIssueKeys, ['CODE-501', 'CODE-502']);

    const unsignedNonCode = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-503', issueType: 'Task', labels: ['docs-only'] })],
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    assert.equal(unsignedNonCode.scoring.score, 100);
    assert.equal(unsignedNonCode.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(unsignedNonCode.scoring.evidenceStatus, EVIDENCE_STATUS.INSUFFICIENT);
    assert.ok(unsignedNonCode.scoring.evidenceGaps.some((g) => g.code === 'NON_CODE_SIGNOFF_MISSING'));

    const md = buildMarkdownReport(signedNonCode, null);
    assert.match(md, /## Explicit Non-Code Exemptions/);
    assert.match(md, /CODE-501, CODE-502/);
  });

  it('never exempts a Bug via no-code alone, only with explicit approval label', () => {
    const unapprovedBug = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-601', issueType: 'Bug', labels: ['no-code', 'qa-passed'] })],
      github: makeGithub({ pullRequests: [], matchedByIssue: {} }),
      now: NOW,
    });

    assert.equal(unapprovedBug.stats.codeIssuesCount, 1);
    assert.equal(unapprovedBug.stats.nonCodeIssuesCount, 0);
    assert.deepEqual(unapprovedBug.scoring.exemptedIssueKeys, []);
    assert.equal(unapprovedBug.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.ok(unapprovedBug.unknowns.some((u) => u.ruleId === 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED'));

    const approvedBug = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [makeIssue({ key: 'CODE-602', issueType: 'Bug', labels: ['no-code', 'qa-approved'] })],
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    assert.equal(approvedBug.stats.codeIssuesCount, 0);
    assert.equal(approvedBug.stats.nonCodeIssuesCount, 1);
    assert.deepEqual(approvedBug.scoring.exemptedIssueKeys, ['CODE-602']);
    assert.equal(approvedBug.scoring.readinessLabel, READINESS_LABELS.READY);
  });

  it('enforces 80% threshold for >3 code issues and 100% threshold for <=3 code issues with mixed non-code work', () => {
    const fourCodeIssuesPlusDoc = [
      makeIssue({ key: 'CODE-701' }),
      makeIssue({ key: 'CODE-702' }),
      makeIssue({ key: 'CODE-703' }),
      makeIssue({ key: 'CODE-704' }),
      makeIssue({ key: 'CODE-705', issueType: 'Task', labels: ['docs-only'] }),
    ];
    const prsFour = fourCodeIssuesPlusDoc.slice(0, 4).map((issue, idx) => makeStrongMergedPr(701 + idx, issue.key));
    const matchedFour = Object.fromEntries(fourCodeIssuesPlusDoc.slice(0, 4).map((issue, idx) => [issue.key, [prsFour[idx]]]));

    const readyMixed = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: fourCodeIssuesPlusDoc,
      github: makeGithub({ pullRequests: prsFour, matchedByIssue: matchedFour }),
      now: NOW,
    });
    assert.equal(readyMixed.scoring.codePrCoverage, 100);
    assert.equal(readyMixed.scoring.requiredCodePrCoverage, 80);
    assert.equal(readyMixed.scoring.nonCodeIssuesCount, 1);
    assert.equal(readyMixed.scoring.readinessLabel, READINESS_LABELS.READY);

    // 3 of 4 code issues = 75% (< 80%) -> Insufficient Evidence
    const threeOfFour = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: fourCodeIssuesPlusDoc,
      github: makeGithub({
        pullRequests: prsFour.slice(0, 3),
        matchedByIssue: Object.fromEntries(fourCodeIssuesPlusDoc.slice(0, 3).map((issue, idx) => [issue.key, [prsFour[idx]]])),
      }),
      now: NOW,
    });
    assert.equal(threeOfFour.scoring.codePrCoverage, 75);
    assert.equal(threeOfFour.scoring.requiredCodePrCoverage, 80);
    assert.equal(threeOfFour.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(threeOfFour.scoring.evidenceStatus, EVIDENCE_STATUS.PARTIAL);

    // 2 of 3 code issues = 67% (< 100% required for <= 3 code issues) -> Insufficient Evidence
    const threeCodeIssues = fourCodeIssuesPlusDoc.slice(0, 3);
    const twoOfThree = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: threeCodeIssues,
      github: makeGithub({
        pullRequests: prsFour.slice(0, 2),
        matchedByIssue: Object.fromEntries(threeCodeIssues.slice(0, 2).map((issue, idx) => [issue.key, [prsFour[idx]]])),
      }),
      now: NOW,
    });
    assert.equal(twoOfThree.scoring.codePrCoverage, 67);
    assert.equal(twoOfThree.scoring.requiredCodePrCoverage, 100);
    assert.equal(twoOfThree.scoring.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
  });

  it('prioritizes At Risk for confirmed critical blocker even when GitHub is offline', () => {
    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues: [
        makeIssue({
          key: 'CODE-801',
          priority: 'Highest',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          isResolved: false,
        }),
      ],
      github: makeGithub({ status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    assert.equal(result.scoring.score, 59);
    assert.equal(result.scoring.readinessLabel, READINESS_LABELS.AT_RISK);
    assert.equal(result.scoring.evidenceStatus, EVIDENCE_STATUS.INSUFFICIENT);
    assert.ok(result.scoring.evidenceGaps.some((g) => g.code === 'GITHUB_UNAVAILABLE'));
  });

  it('exposes only minimized Phase 4E enums, counts, and validated keys to Gemini and summary', () => {
    const issues = [
      makeIssue({ key: 'CODE-901', summary: 'TOP_SECRET_SUMMARY', issueType: 'Task', labels: ['docs-only', 'qa-passed'] }),
    ];
    const result = analyzeRelease({
      project: PROJECT,
      version: VERSION,
      issues,
      github: makeGithub({ repo: 'private-org/secret-repo', status: GITHUB_STATUS.NOT_CONFIGURED }),
      now: NOW,
    });

    const evidence = buildMinimizedEvidence(result, issues);
    const serialized = JSON.stringify(evidence);
    assert.equal(evidence.deterministicReadiness.evidenceStatus, EVIDENCE_STATUS.COMPLETE);
    assert.deepEqual(evidence.deterministicReadiness.evidenceGapCodes, []);
    assert.equal(evidence.counts.nonCodeIssuesCount, 1);
    assert.deepEqual(evidence.exemptedIssueKeys, ['CODE-901']);
    assert.ok(!serialized.includes('TOP_SECRET_SUMMARY'));
    assert.ok(!serialized.includes('private-org/secret-repo'));

    const summary = buildDeterministicSummary(result);
    assert.match(summary.managementSummary, /Explicit non-code exemptions: 1 \(CODE-901\)/);
    assert.match(summary.overallAssessment, /evidence status: complete/);
  });
});
