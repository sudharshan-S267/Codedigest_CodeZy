import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getBackendIntegrationFlags } from '../src/services/config-service.js';
import { sanitizeGeminiModelName } from '../src/core/constants.js';
import {
  analyzeReleaseForRovo,
  getIssueRiskForRovo,
  listProjectReleases,
} from '../src/resolvers/rovo-actions.js';
import { EVIDENCE_STATUS, GITHUB_STATUS, READINESS_LABELS } from '../src/core/constants.js';

describe('Phase 6.1 Rovo prompt alignment and validation hygiene', () => {
  it('references only registered Rovo action keys in manifest.yml prompt', () => {
    const manifest = fs.readFileSync(path.resolve('manifest.yml'), 'utf8');
    assert.ok(!manifest.includes('list-project-releases'), 'Stale action name must be removed from manifest.yml');
    assert.match(manifest, /call codezy-list-releases once a project key is known/);

    // Ensure every codezy-* action reference under rovo:agent prompt exists in registered actions
    const registered = new Set(
      Array.from(manifest.matchAll(/^\s*-\s*key:\s*(codezy-[a-z0-9-]+)\s*$/gm)).map((m) => m[1])
    );
    assert.ok(registered.has('codezy-list-releases'));
    assert.ok(registered.has('codezy-analyze-release'));
    assert.ok(registered.has('codezy-issue-risk'));

    const agentPromptSection = manifest.split('conversationStarters:')[0];
    const promptRefs = Array.from(agentPromptSection.matchAll(/\bcodezy-[a-z0-9-]+\b/g))
      .map((m) => m[0])
      .filter((k) => k !== 'codezy-release-sentinel');
    for (const ref of promptRefs) {
      assert.ok(registered.has(ref), `Prompt references unregistered action key: ${ref}`);
    }
  });

  it('tightens getBackendIntegrationFlags Gemini model validation to match gemini-service', () => {
    assert.equal(sanitizeGeminiModelName('gemini-2.5-flash'), 'gemini-2.5-flash');
    assert.equal(sanitizeGeminiModelName('gemini-2.0-pro-exp-02-05'), 'gemini-2.0-pro-exp-02-05');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: 'gemini-2.5-flash' }).geminiModel, 'gemini-2.5-flash');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: '../secret' }).geminiModel, 'gemini-2.5-flash');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: '..' }).geminiModel, 'gemini-2.5-flash');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: '.hidden' }).geminiModel, 'gemini-2.5-flash');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: 'models/gemini-2.5-flash' }).geminiModel, 'gemini-2.5-flash');
    assert.equal(getBackendIntegrationFlags({ GEMINI_MODEL: 'bad\\model' }).geminiModel, 'gemini-2.5-flash');
  });

  it('validates Jira project keys before calling fetchProjectVersions in Rovo actions', async () => {
    let called = false;
    const fakeDeps = {
      fetchProjectVersionsFn: async () => {
        called = true;
        return { versions: [], truncated: false };
      },
    };

    const listBad = await listProjectReleases({ projectKey: 'bad-key!' }, null, fakeDeps);
    assert.match(listBad.error, /valid Jira project key/i);
    assert.equal(called, false);

    const analyzeBad = await analyzeReleaseForRovo(
      { projectKey: '123INVALID', versionIdOrName: 'v1.0.0' },
      null,
      fakeDeps
    );
    assert.match(analyzeBad.error, /valid Jira project key/i);
    assert.equal(called, false);

    const listOk = await listProjectReleases({ projectKey: 'code_1' }, null, fakeDeps);
    assert.equal(called, true);
    assert.equal(listOk.projectKey, 'CODE_1');
  });

  it('exposes Phase 4C/4E deterministic fields in analyzeReleaseForRovo without recalculating', async () => {
    const mockResult = {
      analysis: {
        project: { name: 'CodeZy', key: 'CODE' },
        version: { name: 'v2.0.0', status: 'unreleased', releaseDate: '2026-12-30' },
        analyzedAt: '2026-12-20T06:00:00.000Z',
        scoring: {
          readinessLabel: READINESS_LABELS.INSUFFICIENT_EVIDENCE,
          score: 100,
          readinessReason: 'Evidence incomplete.',
          evidenceCoverage: 67,
          evidenceStatus: EVIDENCE_STATUS.PARTIAL,
          evidenceGaps: [{ code: 'PROVISIONAL_PR_MATCHES', message: '1 provisional match.' }],
          codePrCoverage: 50,
          requiredCodePrCoverage: 100,
          testCoverage: 50,
          nonCodeIssuesCount: 1,
          exemptedIssueKeys: ['CODE-9'],
          cappedByCriticalBlocker: false,
          formulaSummary: 'Deterministic formula.',
        },
        stats: { totalIssues: 3 },
        riskCounts: { critical: 0 },
        devActivity: {
          available: true,
          status: GITHUB_STATUS.CONNECTED,
          repo: 'acme/repo',
          message: 'Scanned.',
          matchedPrCount: 1,
          openPrs: 0,
          pendingReviews: 0,
          failedChecks: 0,
          mergedPrs: 1,
          provisionalPrCount: 1,
          weakPrCount: 2,
          closedUnmergedPrs: 1,
          unknownChecks: 1,
        },
        unverifiedPrEvidence: [
          {
            number: 44,
            title: 'Unnecessary raw title omitted from Rovo payload',
            state: 'open',
            highestStrength: 'medium',
            reasons: ['provisional_match'],
            reviewStatus: 'pending',
            ciStatus: 'failure',
            hasObservedFailure: true,
            issueKeys: ['CODE-2'],
            url: 'https://github.com/acme/repo/pull/44',
          },
        ],
        risks: [],
        unknowns: [],
      },
    };

    const out = await analyzeReleaseForRovo(
      { projectKey: 'CODE', versionIdOrName: 'v2.0.0' },
      { siteUrl: 'https://codezy.atlassian.net' },
      {
        fetchProjectVersionsFn: async () => ({
          versions: [{ id: '200', name: 'v2.0.0', status: 'unreleased' }],
        }),
        runFullReleaseAnalysisFn: async () => mockResult,
      }
    );

    assert.equal(out.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(out.readinessScore, 100);
    assert.equal(out.evidenceStatus, EVIDENCE_STATUS.PARTIAL);
    assert.deepEqual(out.evidenceGaps, [{ code: 'PROVISIONAL_PR_MATCHES', message: '1 provisional match.' }]);
    assert.equal(out.codePrCoverage, 50);
    assert.equal(out.requiredCodePrCoverage, 100);
    assert.equal(out.testCoverage, 50);
    assert.equal(out.nonCodeIssuesCount, 1);
    assert.deepEqual(out.exemptedIssueKeys, ['CODE-9']);
    assert.equal(out.githubStatus.provisionalPrCount, 1);
    assert.equal(out.githubStatus.weakPrCount, 2);
    assert.equal(out.githubStatus.closedUnmergedPrs, 1);
    assert.equal(out.githubStatus.unknownChecks, 1);
    assert.equal(out.unverifiedPrEvidence.length, 1);
    assert.equal(out.unverifiedPrEvidence[0].hasObservedFailure, true);
    assert.equal('title' in out.unverifiedPrEvidence[0], false);
  });

  it('exposes matchStrength, matchDetails, partialError, and preserves matchSource in getIssueRiskForRovo', async () => {
    const out = await getIssueRiskForRovo(
      { issueKey: 'CODE-7' },
      { siteUrl: 'https://codezy.atlassian.net' },
      {
        runIssueIntelligenceFn: async () => ({
          issue: {
            key: 'CODE-7',
            summary: 'Check evidence',
            status: 'Done',
            priority: 'Medium',
            assignee: 'Alex',
            dueDate: null,
            url: 'https://codezy.atlassian.net/browse/CODE-7',
          },
          isTrackedInRelease: true,
          releases: [],
          githubStatus: { status: GITHUB_STATUS.CONNECTED },
          linkedPrs: [
            {
              number: 55,
              title: 'CODE-7 fix',
              state: 'merged',
              review: { status: 'unknown', partialError: true },
              checks: { status: 'unknown', partialError: true },
              matchSources: { 'CODE-7': 'branch' },
              matchStrength: { 'CODE-7': 'strong' },
              matchDetails: {
                'CODE-7': { primarySource: 'branch', sources: ['branch'], strength: 'strong', isFork: false },
              },
              url: 'https://github.com/acme/repo/pull/55',
            },
          ],
          risks: [],
          unknowns: [],
        }),
      }
    );

    assert.equal(out.linkedPrs[0].matchSource, 'branch');
    assert.equal(out.linkedPrs[0].matchStrength, 'strong');
    assert.equal(out.linkedPrs[0].matchDetails.primarySource, 'branch');
    assert.deepEqual(out.linkedPrs[0].partialError, { review: true, checks: true });
  });
});
