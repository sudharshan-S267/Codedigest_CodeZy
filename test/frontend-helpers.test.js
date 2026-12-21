import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildExemptionRows,
  describeEvidenceGap,
  formatCount,
  formatPercent,
  getCertaintyAppearance,
  getCiAppearance,
  getCiLabel,
  getEvidenceStatusAppearance,
  getEvidenceStatusLabel,
  getGithubBadgeAppearance,
  getIssueLabelFlags,
  getMatchStrengthAppearance,
  getMatchStrengthLabel,
  getPrStateAppearance,
  getProgressRatio,
  getReadinessAppearance,
  getReadinessBannerAppearance,
  getReviewLabel,
  isCurrentAnalysisResponse,
  partitionPullRequestsForDisplay,
  resolveIssueUrlByKey,
  summarizeGithubReliability,
} from '../src/frontend/services/display-helpers.js';
import { EVIDENCE_STATUS, GITHUB_STATUS, READINESS_LABELS } from '../src/core/constants.js';

describe('frontend display-helpers semantic honesty', () => {
  it('rejects stale or unmounted analysis responses', () => {
    assert.equal(isCurrentAnalysisResponse({ mounted: true, responseSeq: 4, latestSeq: 4 }), true);
    assert.equal(isCurrentAnalysisResponse({ mounted: true, responseSeq: 3, latestSeq: 4 }), false);
    assert.equal(isCurrentAnalysisResponse({ mounted: false, responseSeq: 4, latestSeq: 4 }), false);
  });

  it('never uses green (success) for incomplete, unknown, provisional, or weak states', () => {
    assert.equal(getReadinessAppearance(READINESS_LABELS.READY), 'success');
    assert.equal(getReadinessAppearance(READINESS_LABELS.NEEDS_ATTENTION), 'moved');
    assert.equal(getReadinessAppearance(READINESS_LABELS.AT_RISK), 'removed');
    assert.equal(getReadinessAppearance(READINESS_LABELS.INSUFFICIENT_EVIDENCE), 'default');
    assert.equal(getReadinessBannerAppearance(READINESS_LABELS.INSUFFICIENT_EVIDENCE), 'information');

    assert.equal(getEvidenceStatusAppearance(EVIDENCE_STATUS.COMPLETE), 'success');
    assert.equal(getEvidenceStatusAppearance(EVIDENCE_STATUS.PARTIAL), 'moved');
    assert.equal(getEvidenceStatusAppearance(EVIDENCE_STATUS.INSUFFICIENT), 'default');
    assert.equal(getEvidenceStatusLabel(null), 'Not available');

    assert.equal(getMatchStrengthAppearance('strong'), 'success');
    assert.equal(getMatchStrengthAppearance('medium'), 'moved');
    assert.equal(getMatchStrengthAppearance('weak'), 'default');
    assert.equal(getMatchStrengthLabel('medium'), 'Medium (Provisional)');

    assert.equal(getCertaintyAppearance('unknown'), 'default');
    assert.equal(getGithubBadgeAppearance(GITHUB_STATUS.PUBLIC_ONLY), 'moved');
    assert.equal(getGithubBadgeAppearance(GITHUB_STATUS.NOT_CONFIGURED), 'default');
    assert.equal(getPrStateAppearance('closed', null), 'default');
  });

  it('never substitutes 0 for missing numeric fields', () => {
    assert.equal(formatPercent(null), 'Not available');
    assert.equal(formatPercent(undefined), 'Not available');
    assert.equal(formatPercent(0), '0%');
    assert.equal(formatPercent(80), '80%');
    assert.equal(formatCount(null), 'Not available');
    assert.equal(formatCount(0), '0');
    assert.equal(getProgressRatio(null), null);
    assert.equal(getProgressRatio(75), 0.75);
  });

  it('keeps CI and review partial errors visibly unavailable instead of passed', () => {
    assert.equal(getCiAppearance('success', true), 'default');
    assert.equal(getCiLabel({ status: 'success', partialError: true }), 'Unavailable (API error)');
    assert.equal(getCiLabel({ status: 'failure', partialError: true }), 'Failed');
    assert.equal(getReviewLabel({ status: 'unknown', partialError: true }), 'Unavailable (API error)');
  });
});

describe('evidence gaps, reliability, exemptions, and PR partitioning', () => {
  it('describes evidence gaps using backend unknown issue keys without inventing new ones', () => {
    const analysis = {
      unknowns: [
        { ruleId: 'UNKNOWN_NO_LINKED_PR', relatedItem: { type: 'jira_issue', key: 'CODE-12' } },
        { ruleId: 'UNKNOWN_GITHUB_UNAVAILABLE', relatedItem: { type: 'project', key: 'CODE' } },
      ],
      scoring: { exemptedIssueKeys: ['CODE-99'] },
    };

    const prGap = describeEvidenceGap(
      { code: 'INSUFFICIENT_CODE_PR_COVERAGE', message: 'Coverage is 0%.' },
      analysis
    );
    assert.equal(prGap.category, 'Code PR Coverage');
    assert.equal(prGap.evidenceSource, 'Jira + GitHub');
    assert.equal(prGap.state, 'Missing');
    assert.match(prGap.recommendedAction, /branch\/title/i);
    assert.deepEqual(prGap.relatedIssueKeys, ['CODE-12']);

    const signoffGap = describeEvidenceGap(
      { code: 'NON_CODE_SIGNOFF_MISSING', message: 'Missing sign-off.' },
      analysis
    );
    assert.equal(signoffGap.evidenceSource, 'Jira');
    assert.match(signoffGap.recommendedAction, /qa-passed/i);
    assert.deepEqual(signoffGap.relatedIssueKeys, ['CODE-99']);
  });

  it('distinguishes unavailable/rate-limited/unverified gaps and provides fallback guidance for unknown codes', () => {
    const rateLimited = describeEvidenceGap(
      { code: 'GITHUB_RATE_LIMITED', message: 'Rate limit reached.' },
      { unknowns: [] }
    );
    assert.equal(rateLimited.state, 'Unavailable');
    assert.equal(rateLimited.evidenceSource, 'GitHub API');
    assert.match(rateLimited.recommendedAction, /GITHUB_TOKEN/i);

    const bugExemptionGap = describeEvidenceGap(
      { code: 'INSUFFICIENT_CODE_PR_COVERAGE', message: 'Coverage is 0%.' },
      {
        unknowns: [
          {
            ruleId: 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED',
            relatedItem: { type: 'jira_issue', key: 'CODE-77' },
          },
        ],
      }
    );
    assert.match(bugExemptionGap.recommendedAction, /qa-approved/i);
    assert.deepEqual(bugExemptionGap.relatedIssueKeys, ['CODE-77']);

    const unknownGap = describeEvidenceGap({ code: 'FUTURE_GAP_CODE', message: '' }, null);
    assert.equal(unknownGap.category, 'Release Evidence');
    assert.equal(unknownGap.evidenceSource, 'Release');
    assert.equal(unknownGap.state, 'Unverified');
    assert.match(unknownGap.message, /incomplete or could not be verified/i);
    assert.match(unknownGap.recommendedAction, /re-run analysis/i);
  });

  it('resolves related issue URLs from existing issues and falls back to null when missing or unknown', () => {
    const issues = [
      { key: 'CODE-12', url: 'https://demo.atlassian.net/browse/CODE-12' },
      { key: 'CODE-13', url: null },
      { key: 'CODE-14', url: '   ' },
    ];

    assert.equal(
      resolveIssueUrlByKey('CODE-12', issues),
      'https://demo.atlassian.net/browse/CODE-12'
    );
    assert.equal(resolveIssueUrlByKey('CODE-13', issues), null);
    assert.equal(resolveIssueUrlByKey('CODE-14', issues), null);
    assert.equal(resolveIssueUrlByKey('CODE-999', issues), null);
  });

  it('summarizes GitHub reliability strictly from devActivity and evidenceGaps', () => {
    const partial = summarizeGithubReliability({
      devActivity: { available: true, status: GITHUB_STATUS.CONNECTED, totalRepoPrsScanned: 10, unknownChecks: 2 },
      scoring: {
        evidenceGaps: [
          { code: 'GITHUB_PARTIAL_FAILURE' },
          { code: 'GITHUB_ENRICHMENT_TRUNCATED' },
          { code: 'UNKNOWN_CI_STATUS' },
        ],
      },
    });
    assert.equal(partial.isHealthy, false);
    assert.equal(partial.appearance, 'moved');
    assert.equal(partial.flags.length, 3);

    const healthy = summarizeGithubReliability({
      devActivity: { available: true, status: GITHUB_STATUS.CONNECTED, totalRepoPrsScanned: 12 },
      scoring: { evidenceGaps: [] },
    });
    assert.equal(healthy.isHealthy, true);
    assert.equal(healthy.appearance, 'success');
  });

  it('partitions PRs into strong, medium, weak, closed-unmerged, and unverified observed failures', () => {
    const prs = [
      { number: 1, state: 'merged', mergedAt: '2026-12-19', linkedIssueKeys: ['CODE-1'], matchStrength: { 'CODE-1': 'strong' } },
      { number: 2, state: 'open', linkedIssueKeys: ['CODE-2'], matchStrength: { 'CODE-2': 'medium' } },
      { number: 3, state: 'open', linkedIssueKeys: ['CODE-3'], matchStrength: { 'CODE-3': 'weak' } },
      { number: 4, state: 'closed', mergedAt: null, linkedIssueKeys: ['CODE-4'], matchStrength: { 'CODE-4': 'strong' } },
      { number: 5, state: 'open', linkedIssueKeys: ['CODE-5'] }, // legacy without strength -> weak
    ];
    const unverifiedPrEvidence = [
      { number: 2, hasObservedFailure: true, ciStatus: 'failure', reviewStatus: 'unknown' },
      { number: 3, hasObservedFailure: false, ciStatus: 'success', reviewStatus: 'approved' },
    ];

    const grouped = partitionPullRequestsForDisplay(prs, unverifiedPrEvidence);
    assert.deepEqual(grouped.verifiedPrs.map((p) => p.number), [1]);
    assert.deepEqual(grouped.provisionalPrs.map((p) => p.number), [2]);
    assert.deepEqual(grouped.weakPrs.map((p) => p.number), [3, 5]);
    assert.deepEqual(grouped.closedUnmergedPrs.map((p) => p.number), [4]);
    assert.deepEqual(grouped.unverifiedObservedFailures.map((p) => p.number), [2]);
  });

  it('builds non-code exemption rows strictly from backend exemptedIssueKeys', () => {
    const analysis = { scoring: { exemptedIssueKeys: ['CODE-10', 'CODE-11'] } };
    const issues = [
      { key: 'CODE-10', issueType: 'Task', status: 'Done', statusCategory: 'done', labels: ['docs-only', 'qa-passed'], url: 'https://demo.atlassian.net/browse/CODE-10' },
      { key: 'CODE-11', issueType: 'Bug', status: 'Done', statusCategory: 'done', labels: ['no-code', 'qa-approved'] },
      { key: 'CODE-12', issueType: 'Task', status: 'Done', statusCategory: 'done', labels: ['no-code'] }, // ignored because not in backend exemptedIssueKeys
    ];

    const rows = buildExemptionRows(analysis, issues);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0].exemptionLabels, ['docs-only']);
    assert.deepEqual(rows[0].signoffLabels, ['qa-passed']);
    assert.equal(rows[1].isBug, true);
    assert.equal(rows[1].hasBugApproval, true);

    const flags = getIssueLabelFlags(issues[1]);
    assert.deepEqual(flags.approvalLabels, ['qa-approved']);
  });
});

describe('Forge UI Kit static compliance checks', () => {
  const uiFiles = [
    path.resolve('src/frontend/main-ui-kit/jira-global-page.jsx'),
    path.resolve('src/frontend/main-ui-kit/jira-issue-panel.jsx'),
  ];

  it('uses no raw HTML tags, no @forge/ui, and no third-party UI imports', () => {
    // Case-sensitive: lowercase HTML tags are forbidden; PascalCase Forge UI Kit tags (<Button>, <SectionMessage>, etc.) are valid
    const rawHtmlPattern = /<(div|span|button|input|table|thead|tbody|tr|td|th|h[1-6]|p|ul|ol|li|section|header|footer|a)\b/;
    for (const filePath of uiFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      // Strip block/line comments so JSDoc notes mentioning prohibited tags do not false-positive
      const codeOnly = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '');
      assert.doesNotMatch(codeOnly, /from\s+['"]@forge\/ui['"]/, `${filePath} must not import @forge/ui`);
      assert.doesNotMatch(codeOnly, rawHtmlPattern, `${filePath} must not use raw HTML elements`);
      assert.match(codeOnly, /from\s+['"]@forge\/react['"]/, `${filePath} must import @forge/react`);
    }
  });
});
