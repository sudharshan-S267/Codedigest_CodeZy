import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MATCH_STRENGTH,
  extractIssueKeysFromText,
  fetchGithubEvidence,
  matchPullRequestsToIssues,
  summarizeChecks,
  summarizeReviews,
} from '../src/services/github-service.js';
import { parseRepoSlug } from '../src/services/config-service.js';

describe('github-matching and config validation', () => {
  it('validates GitHub repo slugs and rejects invalid inputs', () => {
    assert.equal(parseRepoSlug('octocat/hello-world'), 'octocat/hello-world');
    assert.equal(parseRepoSlug('https://github.com/octocat/hello-world.git'), 'octocat/hello-world');
    assert.equal(parseRepoSlug('https://evil.com/octocat/hello-world'), null);
    assert.equal(parseRepoSlug('../secret'), null);
    assert.equal(parseRepoSlug('only-one-part'), null);
  });

  it('extracts exact Jira issue keys without substring false positives', () => {
    const text = 'feat(CODE-1): fix CODE-10 and XCODE-1 and code-2!';
    const keys = extractIssueKeysFromText(text, 'CODE');
    assert.deepEqual(keys.sort(), ['CODE-1', 'CODE-10', 'CODE-2']);

    // Ensure CODE-1 does not falsely match CODE-100 alone
    assert.deepEqual(extractIssueKeysFromText('Fix CODE-100', 'CODE'), ['CODE-100']);
  });

  it('matches KAN-1 without matching KAN-10 through title, body, or branch', () => {
    const prs = [
      { number: 301, title: 'KAN-1 title fix', headRef: 'main', body: '', state: 'open' },
      { number: 302, title: 'Refactor', headRef: 'feat/KAN-1-auth', body: '', state: 'open' },
      { number: 303, title: 'Refactor', headRef: 'main', body: 'Fixes KAN-1', state: 'open' },
      { number: 304, title: 'KAN-10 release fix', headRef: 'feat/KAN-10', body: 'Fixes KAN-10', state: 'open' },
    ];

    const result = matchPullRequestsToIssues(prs, ['KAN-1'], 'KAN');
    assert.deepEqual(result.matchedPrs.map((pr) => pr.number).sort((a, b) => a - b), [301, 302, 303]);
    assert.equal(result.matchedByIssue['KAN-10'], undefined);
  });

  it('matches PRs strictly to target release issues and records matchSource', () => {
    const prs = [
      { number: 1, title: 'General refactor', headRef: 'feat/CODE-12-ui', body: '', commitMessages: [] },
      { number: 2, title: 'Unrelated PR for CODE-99', headRef: 'main', body: '', commitMessages: [] },
      { number: 3, title: 'Cleanup', headRef: 'cleanup', body: '', commitMessages: ['Closes CODE-15'] },
    ];

    const result = matchPullRequestsToIssues(prs, ['CODE-12', 'CODE-15'], 'CODE');
    assert.equal(result.matchedPrs.length, 2);
    assert.equal(result.matchedByIssue['CODE-12'][0].matchSources['CODE-12'], 'branch');
    assert.equal(result.matchedByIssue['CODE-15'][0].matchSources['CODE-15'], 'commit');
    assert.equal(result.matchedByIssue['CODE-99'], undefined);
  });

  it('summarizes reviewer approvals and requested changes using each reviewer latest review', () => {
    const reviews = [
      { user: { login: 'alice' }, state: 'CHANGES_REQUESTED' },
      { user: { login: 'alice' }, state: 'APPROVED' },
      { user: { login: 'bob' }, state: 'COMMENTED' },
    ];
    const summary = summarizeReviews(reviews);
    assert.equal(summary.status, 'approved');
    assert.equal(summary.approvedCount, 1);
    assert.equal(summary.changesRequestedCount, 0);

    const blocked = summarizeReviews([
      { user: { login: 'alice' }, state: 'APPROVED' },
      { user: { login: 'bob' }, state: 'CHANGES_REQUESTED' },
    ]);
    assert.equal(blocked.status, 'changes_requested');
  });

  it('combines GitHub check runs and commit statuses accurately', () => {
    assert.equal(summarizeChecks(null, null).status, 'unknown');

    const failed = summarizeChecks(
      { check_runs: [{ name: 'unit-tests', status: 'completed', conclusion: 'failure' }] },
      { statuses: [{ context: 'lint', state: 'success' }] }
    );
    assert.equal(failed.status, 'failure');
    assert.deepEqual(failed.failedNames, ['unit-tests']);
    assert.deepEqual(failed.testCheckNames, ['unit-tests']);

    const pending = summarizeChecks(
      { check_runs: [{ name: 'build', status: 'in_progress', conclusion: null }] },
      { statuses: [] }
    );
    assert.equal(pending.status, 'pending');
  });

  it('rejects lowercase prose false positives while supporting lowercase branch names', () => {
    const prs = [
      {
        number: 101,
        title: 'Improve error handling',
        headRef: 'chore/error-handling',
        body: 'Returned http code-404 and zip code-12 in examples.',
        state: 'open',
        commitMessages: ['Handle http code-404 gracefully'],
      },
      {
        number: 102,
        title: 'Improve login flow',
        headRef: 'feat/code-12-login',
        body: '',
        state: 'open',
        commitMessages: [],
      },
      {
        number: 103,
        title: 'Docs note',
        headRef: 'docs/update',
        body: 'fixes code-12',
        state: 'open',
        commitMessages: [],
      },
    ];

    const result = matchPullRequestsToIssues(prs, ['CODE-12', 'CODE-404'], 'CODE');
    assert.equal(result.matchedByIssue['CODE-404'], undefined);

    const branchMatch = result.matchedByIssue['CODE-12'].find((p) => p.number === 102);
    assert.ok(branchMatch);
    assert.equal(branchMatch.matchSources['CODE-12'], 'branch');
    assert.equal(branchMatch.matchStrength['CODE-12'], MATCH_STRENGTH.MEDIUM);
    assert.equal(branchMatch.matchDetails['CODE-12'].primarySource, 'branch');

    // Lowercase body mention with closing verb stays WEAK (never promoted)
    const lowercaseBody = result.matchedByIssue['CODE-12'].find((p) => p.number === 103);
    assert.ok(lowercaseBody);
    assert.equal(lowercaseBody.matchStrength['CODE-12'], MATCH_STRENGTH.WEAK);
  });

  it('classifies commit-body closing trailers as STRONG and plain commit mentions as MEDIUM', async () => {
    const result = matchPullRequestsToIssues(
      [
        {
          number: 201,
          title: 'Refactor auth',
          headRef: 'refactor/auth',
          body: '',
          state: 'open',
          commitMessages: ['Refactor token flow\n\nDetails here.\n\nFixes: CODE-10'],
        },
        {
          number: 202,
          title: 'Small adjustment',
          headRef: 'misc/adjust',
          body: '',
          state: 'open',
          commitMessages: ['Adjust padding related to CODE-11'],
        },
      ],
      ['CODE-10', 'CODE-11'],
      'CODE'
    );

    const trailerPr = result.matchedByIssue['CODE-10'][0];
    assert.equal(trailerPr.matchSources['CODE-10'], 'commit');
    assert.equal(trailerPr.matchStrength['CODE-10'], MATCH_STRENGTH.STRONG);
    assert.deepEqual(trailerPr.matchDetails['CODE-10'].sources, ['commit']);

    const plainCommitPr = result.matchedByIssue['CODE-11'][0];
    assert.equal(plainCommitPr.matchStrength['CODE-11'], MATCH_STRENGTH.MEDIUM);

    // Confirm fetchGithubEvidence preserves multi-line commit bodies
    const evidence = await fetchGithubEvidence(
      { repo: 'acme/repo', projectKey: 'CODE', issueKeys: ['CODE-10'] },
      {
        env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
        fetchImpl: async (url) => {
          if (url.includes('/pulls?')) {
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              json: async () => [
                {
                  number: 201,
                  title: 'Refactor auth',
                  state: 'open',
                  head: { ref: 'refactor/auth', sha: 'sha1', repo: { fork: false, full_name: 'acme/repo' } },
                  base: { ref: 'main', repo: { full_name: 'acme/repo' } },
                  author_association: 'MEMBER',
                  user: null,
                },
              ],
            };
          }
          if (url.includes('/commits?')) {
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              json: async () => [{ commit: { message: 'Refactor auth\n\nCloses CODE-10' } }],
            };
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => (url.includes('/reviews') ? [] : { check_runs: [], statuses: [] }),
          };
        },
      }
    );

    const matched = evidence.matchedByIssue['CODE-10'][0];
    assert.ok(matched);
    assert.equal(matched.author, 'unknown');
    assert.equal(matched.matchDetails['CODE-10'].strength, MATCH_STRENGTH.STRONG);
    assert.equal(matched.matchDetails['CODE-10'].authorAssociation, 'MEMBER');
    assert.equal(matched.matchDetails['CODE-10'].isFork, false);
  });

  it('classifies negated, reverted, fork-origin, incidental body, and closed-unmerged PRs as WEAK', () => {
    const prs = [
      {
        number: 301,
        title: 'Does not fix CODE-20',
        headRef: 'misc/a',
        body: 'Unrelated to CODE-20',
        state: 'open',
        commitMessages: [],
      },
      {
        number: 302,
        title: 'Revert CODE-21 change',
        headRef: 'revert/code-21',
        body: '',
        state: 'open',
        commitMessages: [],
      },
      {
        number: 303,
        title: 'CODE-22 external fork patch',
        headRef: 'feat/CODE-22',
        body: 'Closes CODE-22',
        state: 'open',
        isFork: true,
        authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
        commitMessages: [],
      },
      {
        number: 304,
        title: 'CODE-23 abandoned PR',
        headRef: 'feat/CODE-23',
        body: 'Closes CODE-23',
        state: 'closed',
        mergedAt: null,
        commitMessages: [],
      },
      {
        number: 305,
        title: 'General cleanup',
        headRef: 'cleanup',
        body: 'Mentioned CODE-24 briefly.',
        state: 'open',
        commitMessages: [],
      },
      {
        number: 306,
        title: 'General cleanup',
        headRef: 'cleanup-2',
        body: 'Resolves CODE-25',
        state: 'open',
        commitMessages: [],
      },
    ];

    const result = matchPullRequestsToIssues(
      prs,
      ['CODE-20', 'CODE-21', 'CODE-22', 'CODE-23', 'CODE-24', 'CODE-25'],
      'CODE'
    );

    const d20 = result.matchedByIssue['CODE-20'][0].matchDetails['CODE-20'];
    assert.equal(d20.negated, true);
    assert.equal(d20.strength, MATCH_STRENGTH.WEAK);

    const d21 = result.matchedByIssue['CODE-21'][0].matchDetails['CODE-21'];
    assert.equal(d21.negated, true);
    assert.equal(d21.strength, MATCH_STRENGTH.WEAK);

    const d22 = result.matchedByIssue['CODE-22'][0].matchDetails['CODE-22'];
    assert.equal(d22.isFork, true);
    assert.equal(d22.authorAssociation, 'FIRST_TIME_CONTRIBUTOR');
    assert.equal(d22.strength, MATCH_STRENGTH.WEAK);

    const d23 = result.matchedByIssue['CODE-23'][0].matchDetails['CODE-23'];
    assert.equal(d23.prState, 'closed');
    assert.equal(d23.merged, false);
    assert.equal(d23.strength, MATCH_STRENGTH.WEAK);

    const d24 = result.matchedByIssue['CODE-24'][0].matchDetails['CODE-24'];
    assert.equal(d24.primarySource, 'body');
    assert.equal(d24.strength, MATCH_STRENGTH.WEAK);

    const d25 = result.matchedByIssue['CODE-25'][0].matchDetails['CODE-25'];
    assert.equal(d25.primarySource, 'body');
    assert.equal(d25.strength, MATCH_STRENGTH.MEDIUM);
  });

  it('tracks multiple keys, preserves all matching sources, and handles missing author metadata safely', () => {
    const result = matchPullRequestsToIssues(
      [
        {
          number: 401,
          title: 'CODE-30 release fixes',
          headRef: 'feat/CODE-30-multi',
          body: 'Also mentions CODE-31 in passing.\nCloses CODE-30',
          state: 'merged',
          mergedAt: '2026-12-19T12:00:00Z',
          commitMessages: ['CODE-30 implementation\n\nRefs: CODE-31'],
        },
      ],
      ['CODE-30', 'CODE-31'],
      'CODE'
    );

    const pr = result.matchedPrs[0];
    assert.deepEqual(pr.linkedIssueKeys.sort(), ['CODE-30', 'CODE-31']);
    // Backward-compatible matchSources preserved
    assert.equal(pr.matchSources['CODE-30'], 'branch');
    assert.equal(pr.matchSources['CODE-31'], 'commit');
    // All matching sources recorded
    assert.deepEqual(pr.matchDetails['CODE-30'].sources, ['branch', 'title', 'commit', 'body']);
    assert.deepEqual(pr.matchDetails['CODE-31'].sources, ['commit', 'body']);
    assert.equal(pr.matchDetails['CODE-30'].strength, MATCH_STRENGTH.STRONG);
    assert.equal(pr.matchDetails['CODE-31'].strength, MATCH_STRENGTH.STRONG);
    assert.equal(pr.matchDetails['CODE-30'].prState, 'merged');
    assert.equal(pr.matchDetails['CODE-30'].merged, true);
    assert.equal(pr.matchDetails['CODE-30'].authorAssociation, 'UNKNOWN');
    assert.equal(pr.matchDetails['CODE-30'].isFork, false);
  });
});
