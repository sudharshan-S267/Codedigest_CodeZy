import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkGithubOwnerAllowlist,
  getAllowedGithubOwners,
  parseRepoSlug,
} from '../src/services/config-service.js';
import {
  authorizeGithubRepoTest,
  fetchGithubEvidence,
  testGithubConnection,
} from '../src/services/github-service.js';
import {
  buildJiraIssueUrl,
  normalizeIssue,
  resolveTrustedJiraSiteUrl,
  validateTrustedJiraSiteUrl,
} from '../src/core/jira-normalizer.js';
import { buildMarkdownReport } from '../src/core/report-builder.js';
import { analyzeRelease } from '../src/core/risk-engine.js';

describe('H-1: GitHub repository authorization and owner allowlist', () => {
  it('rejects missing or invalid projectKey', () => {
    const missing = authorizeGithubRepoTest({
      projectKey: '',
      requestedRepo: 'acme/app',
      savedRepo: 'acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: true },
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
    });
    assert.equal(missing.allowed, false);
    assert.equal(missing.code, 'INVALID_PROJECT_KEY');

    const invalid = authorizeGithubRepoTest({
      projectKey: 'CODE;DROP',
      requestedRepo: 'acme/app',
      savedRepo: 'acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: true },
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
    });
    assert.equal(invalid.allowed, false);
    assert.equal(invalid.code, 'INVALID_PROJECT_KEY');
  });

  it('rejects unauthorized repository testing (no browse / non-admin changing repo)', () => {
    const noBrowse = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: 'acme/app',
      savedRepo: 'acme/app',
      permissions: { BROWSE_PROJECTS: false, ADMINISTER_PROJECTS: false },
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
    });
    assert.equal(noBrowse.allowed, false);
    assert.equal(noBrowse.code, 'FORBIDDEN');

    const nonAdminNewRepo = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: 'acme/other-private-repo',
      savedRepo: 'acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: false },
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
    });
    assert.equal(nonAdminNewRepo.allowed, false);
    assert.equal(nonAdminNewRepo.code, 'FORBIDDEN');

    const nonAdminWhenNoneSaved = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: 'acme/app',
      savedRepo: null,
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: false },
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
    });
    assert.equal(nonAdminWhenNoneSaved.allowed, false);
    assert.equal(nonAdminWhenNoneSaved.code, 'FORBIDDEN');
  });

  it('allows authorized repository testing for saved repos (users) and new repos (admins)', () => {
    const env = { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'Acme, partner-org' };

    const userSaved = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: 'acme/app',
      savedRepo: 'Acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: false },
      env,
    });
    assert.equal(userSaved.allowed, true);
    assert.equal(userSaved.repo, 'Acme/app');
    assert.equal(userSaved.isSavedRepo, true);

    const userOmittedUsesSaved = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: '',
      savedRepo: 'Acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: false },
      env,
    });
    assert.equal(userOmittedUsesSaved.allowed, true);
    assert.equal(userOmittedUsesSaved.repo, 'Acme/app');

    const adminChangedRepo = authorizeGithubRepoTest({
      projectKey: 'CODE',
      requestedRepo: 'partner-org/service',
      savedRepo: 'Acme/app',
      permissions: { BROWSE_PROJECTS: true, ADMINISTER_PROJECTS: true },
      env,
    });
    assert.equal(adminChangedRepo.allowed, true);
    assert.equal(adminChangedRepo.repo, 'partner-org/service');
    assert.equal(adminChangedRepo.isSavedRepo, false);
  });

  it('blocks arbitrary private repository probing and fails closed when allowlist is missing', async () => {
    let fetchCalled = false;
    const fakeFetch = async () => {
      fetchCalled = true;
      return {
        ok: true,
        json: async () => ({ full_name: 'victim/secret', private: true, default_branch: 'main' }),
      };
    };

    // Token configured WITHOUT GITHUB_ALLOWED_OWNERS -> must fail closed
    const missingAllowlistResult = await testGithubConnection('victim/secret', {
      env: { GITHUB_TOKEN: 'tok' },
      fetchImpl: fakeFetch,
    });
    assert.equal(missingAllowlistResult.code, 'ALLOWLIST_MISSING');
    assert.equal(missingAllowlistResult.repo, null);
    assert.equal(fetchCalled, false);

    // Owner outside GITHUB_ALLOWED_OWNERS -> blocked before any outbound request
    const disallowedOwnerResult = await testGithubConnection('victim/secret', {
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
      fetchImpl: fakeFetch,
    });
    assert.equal(disallowedOwnerResult.code, 'FORBIDDEN_OWNER');
    assert.equal(disallowedOwnerResult.repo, null);
    assert.equal(fetchCalled, false);

    // fetchGithubEvidence also enforces allowlist as defense-in-depth
    const evidenceResult = await fetchGithubEvidence(
      { repo: 'victim/secret', projectKey: 'CODE', issueKeys: ['CODE-1'] },
      { env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' }, fetchImpl: fakeFetch }
    );
    assert.equal(evidenceResult.code, 'FORBIDDEN_OWNER');
    assert.equal(evidenceResult.repo, null);
    assert.equal(fetchCalled, false);

    // Allowlisted owner still works cleanly
    const allowedFetchResult = await testGithubConnection('acme/public-lib', {
      env: { GITHUB_TOKEN: 'tok', GITHUB_ALLOWED_OWNERS: 'acme' },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          full_name: 'acme/public-lib',
          private: false,
          default_branch: 'main',
          html_url: 'https://github.com/acme/public-lib',
        }),
      }),
    });
    assert.equal(allowedFetchResult.status, 'connected');
    assert.equal(allowedFetchResult.repo, 'acme/public-lib');
  });

  it('strictly validates repository slugs and allowlist entries', () => {
    const invalidSlugs = [
      '',
      'only-owner',
      '../secret',
      'acme/..',
      '-bad/repo',
      'bad-/repo',
      'owner.with.dot/repo',
      'https://evil.com/acme/repo',
      'https://github.com/acme/repo/extra/path',
    ];
    for (const slug of invalidSlugs) {
      assert.equal(parseRepoSlug(slug), null, `Expected invalid slug rejected: ${slug}`);
    }

    assert.deepEqual(
      getAllowedGithubOwners({ GITHUB_ALLOWED_OWNERS: 'Acme, -invalid, good-org, bad/owner, acme' }),
      ['acme', 'good-org']
    );

    // Public-only mode without token and without allowlist stays functional
    assert.equal(checkGithubOwnerAllowlist('octocat/hello-world', {}).allowed, true);
  });
});

describe('M-3: Trusted Jira site URL validation', () => {
  it('rejects forged, non-HTTPS, credentialed, or query-injected siteUrl values', () => {
    const forgedUrls = [
      'https://phishing.example',
      'http://acme.atlassian.net',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://user:pass@acme.atlassian.net',
      'https://acme.atlassian.net?next=https://evil.example',
      'https://acme.atlassian.net#frag',
      'https://acme.atlassian.net.evil.com',
      'https://atlassian.net',
    ];

    for (const badUrl of forgedUrls) {
      assert.equal(validateTrustedJiraSiteUrl(badUrl), null, `Expected forged URL rejected: ${badUrl}`);
      assert.equal(buildJiraIssueUrl(badUrl, 'CODE-1'), null, `Expected issue URL rejected: ${badUrl}`);
    }
  });

  it('derives trusted origin from serverInfo over mismatching contextSiteUrl', () => {
    assert.equal(
      resolveTrustedJiraSiteUrl({
        contextSiteUrl: 'https://phishing.example',
        serverInfoBaseUrl: 'https://acme.atlassian.net/',
      }),
      'https://acme.atlassian.net'
    );

    // Supports verified custom enterprise domain when authoritative serverInfo provides it
    assert.equal(
      resolveTrustedJiraSiteUrl({
        contextSiteUrl: 'https://jira.acme.com',
        serverInfoBaseUrl: 'https://jira.acme.com',
      }),
      'https://jira.acme.com'
    );
    assert.equal(
      buildJiraIssueUrl('https://jira.acme.com', 'CODE-42', 'https://jira.acme.com'),
      'https://jira.acme.com/browse/CODE-42'
    );

    // Fallback accepts valid *.atlassian.net contextSiteUrl, rejects untrusted hosts
    assert.equal(
      resolveTrustedJiraSiteUrl({ contextSiteUrl: 'https://acme.atlassian.net', serverInfoBaseUrl: null }),
      'https://acme.atlassian.net'
    );
    assert.equal(
      resolveTrustedJiraSiteUrl({ contextSiteUrl: 'https://phishing.example', serverInfoBaseUrl: null }),
      null
    );
  });

  it('generates valid Jira links and strips forged URLs from normalized issues and Markdown reports', () => {
    const trustedIssue = normalizeIssue(
      {
        id: '1',
        key: 'CODE-12',
        fields: {
          summary: 'Release blocker',
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          priority: { name: 'Highest' },
          issuelinks: [],
        },
      },
      'https://acme.atlassian.net'
    );
    assert.equal(trustedIssue.url, 'https://acme.atlassian.net/browse/CODE-12');

    // Rejects invalid issue key path manipulation
    assert.equal(buildJiraIssueUrl('https://acme.atlassian.net', '../admin'), null);

    // Forged URL injected into an analysis object is omitted in generated Markdown report
    const forgedIssue = { ...trustedIssue, url: 'https://phishing.example/browse/CODE-12' };
    const analysis = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v1.0', status: 'unreleased' },
      issues: [forgedIssue],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    const mdForged = buildMarkdownReport(analysis);
    assert.doesNotMatch(mdForged, /phishing\.example/);

    const cleanAnalysis = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v1.0', status: 'unreleased' },
      issues: [trustedIssue],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    const mdClean = buildMarkdownReport(cleanAnalysis);
    assert.match(mdClean, /https:\/\/acme\.atlassian\.net\/browse\/CODE-12/);
  });

  it('supports verified custom Jira domains in issue links and Markdown reports while blocking untrusted or forged URLs', () => {
    const customOrigin = resolveTrustedJiraSiteUrl({
      contextSiteUrl: 'https://jira.acme.com',
      serverInfoBaseUrl: 'https://jira.acme.com/',
    });
    assert.equal(customOrigin, 'https://jira.acme.com');

    // Verified custom Jira domain produces valid normalized issue link
    const customIssue = normalizeIssue(
      {
        id: '2',
        key: 'CODE-77',
        fields: {
          summary: 'Custom domain release blocker',
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          priority: { name: 'Highest' },
          issuelinks: [],
        },
      },
      customOrigin,
      customOrigin
    );
    assert.equal(customIssue.url, 'https://jira.acme.com/browse/CODE-77');

    // Markdown report preserves valid link when matching trustedOrigin is supplied
    const customAnalysis = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v2.0', status: 'unreleased' },
      issues: [customIssue],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    const mdCustom = buildMarkdownReport(customAnalysis, null, customOrigin);
    assert.match(mdCustom, /https:\/\/jira\.acme\.com\/browse\/CODE-77/);

    // Without trustedOrigin, custom domain is NOT trusted implicitly
    const mdWithoutOrigin = buildMarkdownReport(customAnalysis);
    assert.doesNotMatch(mdWithoutOrigin, /jira\.acme\.com/);

    // Forged external URL and mismatched *.atlassian.net origin are rejected when trustedOrigin is jira.acme.com
    const forgedExternal = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v2.0', status: 'unreleased' },
      issues: [{ ...customIssue, url: 'https://phishing.example/browse/CODE-77' }],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    assert.doesNotMatch(buildMarkdownReport(forgedExternal, null, customOrigin), /phishing\.example/);

    const mismatchedAtlassian = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v2.0', status: 'unreleased' },
      issues: [{ ...customIssue, url: 'https://other.atlassian.net/browse/CODE-77' }],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    assert.doesNotMatch(buildMarkdownReport(mismatchedAtlassian, null, customOrigin), /other\.atlassian\.net/);

    // Invalid explicit trustedOrigin fails closed (does not fall back to *.atlassian.net)
    const atlassianIssue = normalizeIssue(
      {
        id: '3',
        key: 'CODE-88',
        fields: {
          summary: 'Standard cloud blocker',
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          priority: { name: 'Highest' },
          issuelinks: [],
        },
      },
      'https://acme.atlassian.net'
    );
    const atlassianAnalysis = analyzeRelease({
      project: { id: '1', key: 'CODE', name: 'CodeZy' },
      version: { id: '10', name: 'v2.0', status: 'unreleased' },
      issues: [atlassianIssue],
      github: null,
      now: new Date('2026-12-20T05:00:00Z'),
    });
    assert.doesNotMatch(
      buildMarkdownReport(atlassianAnalysis, null, 'http://acme.atlassian.net'),
      /acme\.atlassian\.net/
    );
    // Existing *.atlassian.net continues working with explicit matching trustedOrigin and with default null
    assert.match(
      buildMarkdownReport(atlassianAnalysis, null, 'https://acme.atlassian.net'),
      /https:\/\/acme\.atlassian\.net\/browse\/CODE-88/
    );
    assert.match(
      buildMarkdownReport(atlassianAnalysis),
      /https:\/\/acme\.atlassian\.net\/browse\/CODE-88/
    );
  });
});
