/**
 * Orchestration service combining Jira, GitHub config/evidence, and the
 * deterministic risk engine. Shared by global page resolvers, issue panel
 * resolvers, and Rovo Agent actions so every surface reports the exact same truth.
 */

import { GITHUB_STATUS } from '../core/constants.js';
import { analyzeRelease, buildIssuePanelAnalysis } from '../core/risk-engine.js';
import { assertCanBrowseProject } from './auth-service.js';
import { getBackendIntegrationFlags, getProjectRepoConfig } from './config-service.js';
import { fetchGithubEvidence } from './github-service.js';
import {
  fetchIssue,
  fetchProject,
  fetchProjectVersions,
  fetchReleaseIssues,
} from './jira-service.js';

function createNotConfiguredGithub(message) {
  return {
    status: GITHUB_STATUS.NOT_CONFIGURED,
    message,
    repo: null,
    pullRequests: [],
    matchedByIssue: {},
    totalRepoPrsScanned: 0,
    diagnostics: {
      partialFailure: false,
      rateLimited: false,
      failedCalls: 0,
      failedByEndpoint: { pulls: 0, commits: 0, reviews: 0, checkRuns: 0, statuses: 0 },
      skippedEnrichmentCount: 0,
      truncated: {
        prs: false,
        commits: false,
        reviews: false,
        checkRuns: false,
        statuses: false,
        enrichTargets: false,
      },
      rateLimitMessage: null,
    },
  };
}

/**
 * Create a scoped view of an already-fetched GitHub evidence object limited
 * to a specific set of Jira issue keys (zero extra network calls).
 */
function scopeGithubEvidence(github, issueKeys) {
  if (!github) return null;
  const targetKeys = new Set(
    (Array.isArray(issueKeys) ? issueKeys : []).map((k) => String(k).toUpperCase())
  );
  const matchedByIssue = {};
  const prMap = new Map();

  for (const key of targetKeys) {
    const prs = github.matchedByIssue?.[key];
    if (Array.isArray(prs) && prs.length > 0) {
      matchedByIssue[key] = prs;
      for (const pr of prs) {
        if (!prMap.has(pr.number)) {
          prMap.set(pr.number, pr);
        }
      }
    }
  }

  return {
    ...github,
    pullRequests: Array.from(prMap.values()),
    matchedByIssue,
  };
}

/**
 * Run a complete release-readiness analysis for a Jira project + version ID.
 */
export async function runFullReleaseAnalysis({
  projectKey,
  versionId,
  contextSiteUrl = null,
  preloadedGithub = null,
}) {
  const cleanProjectKey = String(projectKey || '').trim().toUpperCase();
  const cleanVersionId = String(versionId || '').trim();

  if (!cleanProjectKey || !cleanVersionId) {
    throw new Error('Both projectKey and versionId are required.');
  }

  // Enforce Jira Browse permission before reading any KVS config for this project
  await assertCanBrowseProject(cleanProjectKey);

  const [project, versionsResult, issuesResult, repoConfig] = await Promise.all([
    fetchProject(cleanProjectKey),
    fetchProjectVersions(cleanProjectKey),
    fetchReleaseIssues(cleanProjectKey, cleanVersionId, contextSiteUrl),
    getProjectRepoConfig(cleanProjectKey),
  ]);

  const version = versionsResult.versions.find((v) => v.id === cleanVersionId) || null;
  if (!version) {
    throw new Error(`Release version ID "${cleanVersionId}" was not found in project ${cleanProjectKey}.`);
  }

  let github;
  if (preloadedGithub) {
    github = scopeGithubEvidence(
      preloadedGithub,
      issuesResult.issues.map((i) => i.key)
    );
  } else if (repoConfig?.repo) {
    github = await fetchGithubEvidence({
      repo: repoConfig.repo,
      projectKey: cleanProjectKey,
      issueKeys: issuesResult.issues.map((i) => i.key),
    });
  } else {
    github = createNotConfiguredGithub(
      `No GitHub repository is mapped to project ${cleanProjectKey}. Configure one in the Integrations tab to analyze PRs, code reviews, and CI checks.`
    );
  }

  const analysis = analyzeRelease({
    project,
    version,
    issues: issuesResult.issues,
    github,
  });

  // Attach linked PR counts per issue so the Issues table stays clean and informative
  const issuesWithLinks = issuesResult.issues.map((issue) => ({
    ...issue,
    linkedPrs: github.matchedByIssue?.[issue.key] || [],
  }));

  return {
    analysis,
    issues: issuesWithLinks,
    githubPullRequests: github.pullRequests || [],
    issuesTruncated: issuesResult.truncated,
    trustedSiteOrigin: issuesResult.siteUrl || null,
    repoConfig,
    integrations: getBackendIntegrationFlags(),
  };
}

/**
 * Run focused release-intelligence analysis for a single Jira issue (Issue Panel / Rovo).
 *
 * M-4 optimization: fetches GitHub evidence AT MOST ONCE per invocation by
 * loading the issue and up to 2 tracked parent releases' Jira issues first,
 * then sharing that single GitHub snapshot across all analyses.
 * (No persistent KVS caching is used — separate invocations still fetch fresh data.)
 */
export async function runIssueIntelligence({ issueKey, contextSiteUrl = null }, deps = {}) {
  const fetchIssueFn = deps.fetchIssueFn || fetchIssue;
  const fetchProjectFn = deps.fetchProjectFn || fetchProject;
  const fetchProjectVersionsFn = deps.fetchProjectVersionsFn || fetchProjectVersions;
  const fetchReleaseIssuesFn = deps.fetchReleaseIssuesFn || fetchReleaseIssues;
  const assertCanBrowseFn = deps.assertCanBrowseFn || assertCanBrowseProject;
  const getRepoConfigFn = deps.getRepoConfigFn || getProjectRepoConfig;
  const fetchGithubFn = deps.fetchGithubEvidenceFn || fetchGithubEvidence;

  const issue = await fetchIssueFn(issueKey, contextSiteUrl);
  if (!issue) {
    throw new Error(`Issue ${issueKey} could not be loaded.`);
  }

  await assertCanBrowseFn(issue.projectKey);

  const trackedVersions = (issue.fixVersions || []).slice(0, 2);

  // Load KVS repo config + parent release Jira data before calling GitHub once
  const [repoConfig, projectMeta, versionsResult] = await Promise.all([
    getRepoConfigFn(issue.projectKey),
    trackedVersions.length > 0 ? fetchProjectFn(issue.projectKey).catch(() => null) : null,
    trackedVersions.length > 0 ? fetchProjectVersionsFn(issue.projectKey).catch(() => null) : null,
  ]);

  const releaseData = [];
  const allIssueKeys = new Set([issue.key]);

  if (trackedVersions.length > 0 && projectMeta && versionsResult?.versions) {
    const versionResults = await Promise.all(
      trackedVersions.map(async (version) => {
        const fullVersion = versionsResult.versions.find((v) => v.id === version.id);
        if (!fullVersion) return null;
        try {
          const issuesRes = await fetchReleaseIssuesFn(
            issue.projectKey,
            version.id,
            contextSiteUrl
          );
          return { version: fullVersion, issues: issuesRes.issues || [] };
        } catch {
          return null;
        }
      })
    );

    for (const item of versionResults) {
      if (!item) continue;
      releaseData.push(item);
      for (const relIssue of item.issues) {
        allIssueKeys.add(relIssue.key);
      }
    }
  }

  // Single GitHub fetch shared across the issue AND its tracked parent releases
  let sharedGithub;
  if (repoConfig?.repo) {
    sharedGithub = await fetchGithubFn({
      repo: repoConfig.repo,
      projectKey: issue.projectKey,
      issueKeys: Array.from(allIssueKeys),
    });
  } else {
    sharedGithub = createNotConfiguredGithub(
      `No GitHub repository is mapped to project ${issue.projectKey}.`
    );
  }

  const releaseAnalyses = releaseData.map(({ version, issues }) =>
    analyzeRelease({
      project: projectMeta,
      version,
      issues,
      github: scopeGithubEvidence(
        sharedGithub,
        issues.map((i) => i.key)
      ),
    })
  );

  return buildIssuePanelAnalysis({
    issue,
    releaseAnalyses,
    github: scopeGithubEvidence(sharedGithub, [issue.key]),
  });
}
