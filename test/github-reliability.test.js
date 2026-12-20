import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchGithubEvidence,
  summarizeChecks,
  summarizeReviews,
  testGithubConnection,
} from '../src/services/github-service.js';
import { runIssueIntelligence } from '../src/services/analysis-service.js';
import { GITHUB_STATUS } from '../src/core/constants.js';

function makeHeaders(map = {}) {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    get: (name) => (lower.has(String(name).toLowerCase()) ? lower.get(String(name).toLowerCase()) : null),
  };
}

function makeResponse({ ok = true, status = 200, body = {}, headers = {}, textBody = null }) {
  return {
    ok,
    status,
    headers: makeHeaders(headers),
    json: async () => body,
    text: async () => (textBody !== null ? textBody : JSON.stringify(body)),
  };
}

describe('M-4: Unified request handling, timeouts, and single-fetch reuse', () => {
  it('routes ALL GitHub requests (PRs, commits, reviews, check-runs, status) through fetchImpl', async () => {
    const calledUrls = [];
    const fetchImpl = async (url, opts) => {
      calledUrls.push(url);
      assert.ok(opts.signal, 'Expected AbortSignal to be passed');
      if (url.includes('/pulls?')) {
        return makeResponse({
          body: [
            {
              number: 10,
              title: 'CODE-1 feature',
              state: 'open',
              head: { ref: 'feat/CODE-1', sha: 'sha123' },
              base: { ref: 'main' },
              user: { login: 'dev1' },
              html_url: 'https://github.com/acme/repo/pull/10',
            },
          ],
        });
      }
      if (url.includes('/pulls/10/commits')) {
        return makeResponse({ body: [{ commit: { message: 'CODE-1 init' } }] });
      }
      if (url.includes('/pulls/10/reviews')) {
        return makeResponse({ body: [{ id: 1, user: { login: 'rev1' }, state: 'APPROVED', submitted_at: '2026-12-19T10:00:00Z' }] });
      }
      if (url.includes('/commits/sha123/check-runs')) {
        return makeResponse({
          body: { check_runs: [{ id: 1, name: 'unit-tests', status: 'completed', conclusion: 'success', completed_at: '2026-12-19T11:00:00Z' }] },
        });
      }
      if (url.includes('/commits/sha123/status')) {
        return makeResponse({ body: { total_count: 1, statuses: [{ context: 'lint', state: 'success' }] } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const result = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      { env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' }, fetchImpl }
    );

    assert.equal(result.status, GITHUB_STATUS.CONNECTED);
    assert.ok(calledUrls.some((u) => u.includes('/pulls?')));
    assert.ok(calledUrls.some((u) => u.includes('/pulls/10/commits')));
    assert.ok(calledUrls.some((u) => u.includes('/pulls/10/reviews')));
    assert.ok(calledUrls.some((u) => u.includes('/commits/sha123/check-runs')));
    assert.ok(calledUrls.some((u) => u.includes('/commits/sha123/status')));
    // No unmatched commit lookups when CODE-1 already matched in branch/title
    assert.equal(calledUrls.filter((u) => u.includes('/commits?')).length, 1);
    assert.equal(result.diagnostics.partialFailure, false);
    assert.equal(result.diagnostics.rateLimited, false);
    assert.equal(result.diagnostics.failedCalls, 0);
  });

  it('aborts timed-out GitHub requests via AbortController and never exposes raw internal errors', async () => {
    let aborted = false;
    const timeoutRes = await testGithubConnection('acme/repo', {
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
      timeoutMs: 25,
      fetchImpl: (_url, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            aborted = true;
            const err = new Error('internal socket hangup secret=xyz');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    assert.equal(aborted, true);
    assert.equal(timeoutRes.status, GITHUB_STATUS.ERROR);
    assert.match(timeoutRes.message, /timed out/i);
    assert.ok(!timeoutRes.message.includes('secret=xyz'));

    const internalErr = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        fetchImpl: async () => {
          throw new Error('ECONNRESET internal-host.local token=ghp_abc');
        },
      }
    );
    assert.equal(internalErr.status, GITHUB_STATUS.ERROR);
    assert.ok(!internalErr.message.includes('internal-host.local'));
    assert.ok(!internalErr.message.includes('ghp_abc'));
  });

  it('calls fetchGithubEvidence exactly ONCE per runIssueIntelligence invocation with 2 tracked releases', async () => {
    let githubCalls = 0;
    const sharedPr = {
      number: 5,
      title: 'CODE-1 fix',
      state: 'open',
      headRef: 'feat/CODE-1',
      baseRef: 'main',
      url: 'https://github.com/acme/repo/pull/5',
      matchSources: { 'CODE-1': 'branch' },
      review: { status: 'approved', approvedCount: 1, changesRequestedCount: 0, totalReviews: 1, partialError: false },
      checks: { status: 'success', totalChecks: 1, failedNames: [], passedNames: ['ci'], pendingNames: [], testCheckNames: [], partialError: false },
    };

    const intelligence = await runIssueIntelligence(
      { issueKey: 'CODE-1', contextSiteUrl: 'https://acme.atlassian.net' },
      {
        fetchIssueFn: async () => ({
          id: '1',
          key: 'CODE-1',
          summary: 'Issue one',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          isResolved: false,
          priority: 'High',
          assignee: 'Dev',
          dueDate: null,
          labels: [],
          projectKey: 'CODE',
          fixVersions: [
            { id: '10', name: 'v1.0', status: 'unreleased', released: false },
            { id: '20', name: 'v1.1', status: 'unreleased', released: false },
          ],
          dependencies: { blockedBy: [], blocks: [], otherLinks: [] },
          url: 'https://acme.atlassian.net/browse/CODE-1',
        }),
        assertCanBrowseFn: async () => {},
        getRepoConfigFn: async () => ({ repo: 'acme/repo' }),
        fetchProjectFn: async () => ({ id: '1', key: 'CODE', name: 'CodeZy' }),
        fetchProjectVersionsFn: async () => ({
          versions: [
            { id: '10', name: 'v1.0', status: 'unreleased', released: false },
            { id: '20', name: 'v1.1', status: 'unreleased', released: false },
          ],
        }),
        fetchReleaseIssuesFn: async (_pk, vid) => ({
          issues: [
            {
              id: '1',
              key: 'CODE-1',
              summary: 'Issue one',
              status: 'In Progress',
              statusCategory: 'indeterminate',
              isResolved: false,
              priority: 'High',
              assignee: 'Dev',
              dependencies: { blockedBy: [], blocks: [], otherLinks: [] },
            },
            {
              id: vid,
              key: vid === '10' ? 'CODE-2' : 'CODE-3',
              summary: 'Other issue',
              status: 'Done',
              statusCategory: 'done',
              isResolved: true,
              priority: 'Medium',
              assignee: 'Dev',
              dependencies: { blockedBy: [], blocks: [], otherLinks: [] },
            },
          ],
        }),
        fetchGithubEvidenceFn: async ({ issueKeys }) => {
          githubCalls += 1;
          assert.deepEqual(issueKeys.sort(), ['CODE-1', 'CODE-2', 'CODE-3']);
          return {
            status: GITHUB_STATUS.CONNECTED,
            message: 'Connected',
            repo: 'acme/repo',
            pullRequests: [sharedPr],
            matchedByIssue: { 'CODE-1': [sharedPr] },
            totalRepoPrsScanned: 1,
            diagnostics: { partialFailure: false, rateLimited: false, failedCalls: 0, truncated: {} },
          };
        },
      }
    );

    assert.equal(githubCalls, 1);
    assert.equal(intelligence.releases.length, 2);
    assert.equal(intelligence.linkedPrs.length, 1);
  });
});

describe('M-4: Rate limits, partial failures, and honest diagnostics', () => {
  it('handles HTTP 429 and secondary HTTP 403 without misclassifying as TOKEN_REQUIRED', async () => {
    const res429 = await testGithubConnection('acme/repo', {
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
      fetchImpl: async () =>
        makeResponse({ ok: false, status: 429, headers: { 'retry-after': '45' } }),
    });
    assert.equal(res429.status, GITHUB_STATUS.ERROR);
    assert.equal(res429.rateLimited, true);
    assert.match(res429.message, /429/);
    assert.match(res429.message, /45 second/);

    const secondary403 = await testGithubConnection('acme/repo', {
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
      fetchImpl: async () =>
        makeResponse({
          ok: false,
          status: 403,
          headers: { 'x-ratelimit-remaining': '4999', 'retry-after': '30' },
          textBody: JSON.stringify({ message: 'You have exceeded a secondary rate limit' }),
        }),
    });
    assert.equal(secondary403.status, GITHUB_STATUS.ERROR);
    assert.notEqual(secondary403.status, GITHUB_STATUS.TOKEN_REQUIRED);
    assert.equal(secondary403.rateLimited, true);
    assert.match(secondary403.message, /secondary rate limit/i);
    assert.match(secondary403.message, /30 second/);
  });

  it('never reports CI success when check-runs failed and distinguishes review API failures from 0 reviews', async () => {
    // Direct unit check on summarizeChecks
    const partialCi = summarizeChecks(
      null,
      { statuses: [{ context: 'lint', state: 'success' }] },
      { checkRunsFailed: true, statusesFailed: false }
    );
    assert.equal(partialCi.status, 'unknown');
    assert.equal(partialCi.partialError, true);
    assert.deepEqual(partialCi.unavailableSources, ['check_runs']);

    // Real failure observed on surviving source is still preserved
    const failureStillVisible = summarizeChecks(
      null,
      { statuses: [{ context: 'lint', state: 'failure' }] },
      { checkRunsFailed: true, statusesFailed: false }
    );
    assert.equal(failureStillVisible.status, 'failure');
    assert.equal(failureStillVisible.partialError, true);

    // End-to-end via fetchGithubEvidence with failing /check-runs and /reviews
    const evidence = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        fetchImpl: async (url) => {
          if (url.includes('/pulls?')) {
            return makeResponse({
              body: [
                {
                  number: 7,
                  title: 'CODE-1 work',
                  state: 'open',
                  head: { ref: 'feat/CODE-1', sha: 'abc' },
                  base: { ref: 'main' },
                },
              ],
            });
          }
          if (url.includes('/commits?')) return makeResponse({ body: [] });
          if (url.includes('/reviews?')) return makeResponse({ ok: false, status: 500 });
          if (url.includes('/check-runs?')) return makeResponse({ ok: false, status: 502 });
          if (url.includes('/status?')) {
            return makeResponse({ body: { total_count: 1, statuses: [{ context: 'lint', state: 'success' }] } });
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      }
    );

    const pr = evidence.pullRequests[0];
    assert.equal(pr.review.status, 'unknown');
    assert.equal(pr.review.partialError, true);
    assert.equal(pr.checks.status, 'unknown');
    assert.equal(pr.checks.partialError, true);
    assert.equal(evidence.diagnostics.partialFailure, true);
    assert.equal(evidence.diagnostics.failedCalls, 2);
    assert.equal(evidence.diagnostics.failedByEndpoint.reviews, 1);
    assert.equal(evidence.diagnostics.failedByEndpoint.checkRuns, 1);
    assert.match(evidence.message, /failed/i);
  });

  it('preserves public-only mode when no GITHUB_TOKEN or allowlist is configured', async () => {
    const res = await fetchGithubEvidence(
      { repo: 'octocat/hello-world', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      {
        env: {},
        fetchImpl: async () => makeResponse({ body: [] }),
      }
    );
    assert.equal(res.status, GITHUB_STATUS.PUBLIC_ONLY);
    assert.match(res.message, /Public mode/i);
    assert.equal(res.diagnostics.partialFailure, false);
  });
});

describe('M-4: Pagination, truncation, latest check-run, and review ordering', () => {
  it('follows bounded Link pagination and records truncation when maxPages is reached', async () => {
    const makeBatch = (start, count) =>
      Array.from({ length: count }, (_, idx) => ({
        number: start + idx,
        title: `PR ${start + idx}`,
        state: 'open',
        head: { ref: 'misc', sha: `sha${start + idx}` },
        base: { ref: 'main' },
      }));

    const evidence = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-999'] },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        maxPrPages: 2,
        scanUnmatchedCommits: false,
        fetchImpl: async (url) => {
          if (url.includes('page=2')) {
            return makeResponse({
              body: makeBatch(101, 100),
              headers: { link: '<https://api.github.com/repos/acme/repo/pulls?page=3>; rel="next"' },
            });
          }
          return makeResponse({
            body: makeBatch(1, 100),
            headers: { link: '<https://api.github.com/repos/acme/repo/pulls?page=2>; rel="next"' },
          });
        },
      }
    );

    assert.equal(evidence.totalRepoPrsScanned, 200);
    assert.equal(evidence.diagnostics.truncated.prs, true);
    assert.match(evidence.message, /truncated/i);
  });

  it('selects the latest check run per check name so passing re-runs replace stale failures', () => {
    const checks = summarizeChecks(
      {
        check_runs: [
          { id: 1, name: 'unit-tests', status: 'completed', conclusion: 'failure', completed_at: '2026-12-19T09:00:00Z' },
          { id: 2, name: 'unit-tests', status: 'completed', conclusion: 'success', completed_at: '2026-12-19T10:00:00Z' },
        ],
      },
      null
    );
    assert.equal(checks.status, 'success');
    assert.deepEqual(checks.failedNames, []);
    assert.deepEqual(checks.passedNames, ['unit-tests']);
    assert.equal(checks.partialError, false);
  });

  it('sorts reviews by submitted_at and avoids collisions on missing reviewer identities', () => {
    // Out-of-order timestamps: Alice approved AFTER earlier CHANGES_REQUESTED
    const sorted = summarizeReviews([
      { id: 2, user: { login: 'alice' }, state: 'APPROVED', submitted_at: '2026-12-19T12:00:00Z' },
      { id: 1, user: { login: 'alice' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-19T09:00:00Z' },
    ]);
    assert.equal(sorted.status, 'approved');
    assert.equal(sorted.approvedCount, 1);
    assert.equal(sorted.changesRequestedCount, 0);

    // Two reviews with missing `user` must NOT overwrite each other
    const anon = summarizeReviews([
      { id: 10, user: null, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-19T09:00:00Z' },
      { id: 11, user: null, state: 'APPROVED', submitted_at: '2026-12-19T10:00:00Z' },
    ]);
    assert.equal(anon.changesRequestedCount, 1);
    assert.equal(anon.approvedCount, 1);
    assert.equal(anon.status, 'changes_requested');

    // Genuine 0 reviews vs API partialError
    assert.equal(summarizeReviews([], { partialError: false }).status, 'pending');
    assert.equal(summarizeReviews([], { partialError: false }).partialError, false);
    assert.equal(summarizeReviews(null, { partialError: true }).status, 'unknown');
    assert.equal(summarizeReviews(null, { partialError: true }).partialError, true);
  });
});
