import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fetchGithubEvidence } from '../src/services/github-service.js';
import { buildMarkdownReport } from '../src/core/report-builder.js';
import { GITHUB_STATUS, JIRA_PROJECT_KEY_REGEX, READINESS_LABELS } from '../src/core/constants.js';

function makeHeaders(map = {}) {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    get: (name) => (lower.has(String(name).toLowerCase()) ? lower.get(String(name).toLowerCase()) : null),
  };
}

function makeResponse({ ok = true, status = 200, body = {}, headers = {} }) {
  return {
    ok,
    status,
    headers: makeHeaders(headers),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('Phase 7 hardening regression tests', () => {
  it('bounds concurrent GitHub API sub-requests to avoid secondary rate-limit bursts', async () => {
    let active = 0;
    let peak = 0;
    const prs = Array.from({ length: 12 }, (_, idx) => ({
      number: idx + 1,
      title: `CODE-${idx + 1} patch`,
      state: 'open',
      head: { ref: `feat/CODE-${idx + 1}`, sha: `sha${idx + 1}` },
      base: { ref: 'main' },
      user: { login: 'dev' },
      html_url: `https://github.com/acme/repo/pull/${idx + 1}`,
    }));
    const issueKeys = prs.map((_, idx) => `CODE-${idx + 1}`);

    const result = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        fetchImpl: async (url) => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 8));
          active -= 1;
          if (url.includes('/pulls?')) return makeResponse({ body: prs });
          if (url.includes('/commits?')) return makeResponse({ body: [] });
          if (url.includes('/reviews?')) return makeResponse({ body: [] });
          if (url.includes('/check-runs?')) return makeResponse({ body: { check_runs: [] } });
          if (url.includes('/status?')) return makeResponse({ body: { total_count: 0, statuses: [] } });
          throw new Error(`Unexpected URL: ${url}`);
        },
      }
    );

    assert.equal(result.status, GITHUB_STATUS.CONNECTED);
    // 5 PR workers * up to 2 parallel CI calls (check-runs + status) = max 10 (never 36–45!)
    assert.ok(peak <= 10, `Expected bounded concurrency (<=10), got peak=${peak}`);
  });

  it('prioritizes strong active/merged PRs over closed-unmerged PRs when enrichment cap is reached', async () => {
    const closedPrs = Array.from({ length: 15 }, (_, idx) => ({
      number: idx + 1,
      title: `CODE-1 old closed attempt ${idx + 1}`,
      state: 'closed',
      merged_at: null,
      head: { ref: 'old/CODE-1', sha: `closed${idx + 1}` },
      base: { ref: 'main' },
    }));
    const strongPr = {
      number: 99,
      title: 'CODE-1 real merged fix',
      state: 'closed',
      merged_at: '2026-12-19T12:00:00Z',
      head: { ref: 'feat/CODE-1', sha: 'strong99' },
      base: { ref: 'main' },
    };

    const enrichedReviews = [];
    const result = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        scanUnmatchedCommits: false,
        fetchImpl: async (url) => {
          if (url.includes('/pulls?')) return makeResponse({ body: [...closedPrs, strongPr] });
          if (url.includes('/reviews?')) {
            const match = url.match(/\/pulls\/(\d+)\/reviews/);
            if (match) enrichedReviews.push(Number(match[1]));
            return makeResponse({
              body: [{ id: 1, user: { login: 'rev' }, state: 'APPROVED', submitted_at: '2026-12-19T12:00:00Z' }],
            });
          }
          if (url.includes('/commits?')) return makeResponse({ body: [] });
          if (url.includes('/check-runs?')) return makeResponse({ body: { check_runs: [] } });
          if (url.includes('/status?')) return makeResponse({ body: { total_count: 0, statuses: [] } });
          throw new Error(`Unexpected URL: ${url}`);
        },
      }
    );

    assert.equal(result.diagnostics.truncated.enrichTargets, true);
    assert.equal(result.diagnostics.skippedEnrichmentCount, 1);
    assert.ok(enrichedReviews.includes(99), 'Strong merged PR #99 must be prioritized for enrichment');
  });

  it('neutralizes injected Markdown links and headings inside exported report fields', () => {
    const analysis = {
      analyzedAt: '2026-12-20T06:00:00.000Z',
      project: { key: 'CODE', name: 'CodeZy\n# Forged Project' },
      version: { name: 'v1.0', status: 'unreleased', releaseDate: '2026-12-30' },
      scoring: {
        baseScore: 100,
        score: 59,
        totalDeduction: 15,
        cappedByCriticalBlocker: true,
        criticalCapValue: 59,
        readinessLabel: READINESS_LABELS.AT_RISK,
        evidenceStatus: 'insufficient',
        evidenceCoverage: 33,
        codePrCoverage: 0,
        requiredCodePrCoverage: 100,
        testCoverage: 0,
        nonCodeIssuesCount: 0,
        exemptedIssueKeys: [],
        evidenceGaps: [{ code: 'GITHUB_UNAVAILABLE', message: 'Missing [evil](https://evil.example)' }],
        breakdown: [],
      },
      stats: { totalIssues: 1, resolvedIssues: 0, unresolvedIssues: 1 },
      riskCounts: { critical: 1, high: 0, medium: 0, low: 0, confirmed: 1, potential: 0 },
      risks: [
        {
          id: 'r1',
          severity: 'critical',
          certainty: 'confirmed',
          title: 'Crash [click me](https://phishing.example)',
          explanation: 'Summary had\n# Fake Heading and [link](https://bad.example)',
          recommendedAction: 'Fix it [now](https://bad2.example)',
          relatedItem: { type: 'jira_issue', key: 'CODE-1', url: 'https://demo.atlassian.net/browse/CODE-1' },
        },
      ],
      unknowns: [
        {
          title: 'Unknown [x](https://bad3.example)',
          explanation: 'No data\n## Fake Section',
        },
      ],
      devActivity: { available: false, status: 'not_configured', message: 'Not connected [x](https://bad4.example)' },
      unverifiedPrEvidence: [
        {
          number: 7,
          state: 'open',
          highestStrength: 'weak',
          reasons: ['weak_match'],
          issueKeys: ['CODE-1'],
          reviewStatus: 'unknown',
          ciStatus: 'unknown',
          hasObservedFailure: false,
        },
      ],
    };

    const md = buildMarkdownReport(analysis, null, 'https://demo.atlassian.net');
    assert.ok(!md.includes('](https://phishing.example)'));
    assert.ok(!md.includes('](https://evil.example)'));
    assert.ok(!md.includes('](https://bad.example)'));
    assert.ok(!md.includes('](https://bad2.example)'));
    assert.ok(!md.includes('](https://bad3.example)'));
    assert.ok(!md.includes('](https://bad4.example)'));
    assert.ok(!md.includes('\n# Forged Project'));
    assert.ok(!md.includes('\n## Fake Section'));
  });

  it('rejects JQL-unsafe project keys with shared JIRA_PROJECT_KEY_REGEX', () => {
    assert.equal(JIRA_PROJECT_KEY_REGEX.test('CODE'), true);
    assert.equal(JIRA_PROJECT_KEY_REGEX.test('CODE_2'), true);
    assert.equal(JIRA_PROJECT_KEY_REGEX.test('CODE" OR 1=1'), false);
    assert.equal(JIRA_PROJECT_KEY_REGEX.test('CODE\\'), false);
    assert.equal(JIRA_PROJECT_KEY_REGEX.test('1CODE'), false);
  });
});
