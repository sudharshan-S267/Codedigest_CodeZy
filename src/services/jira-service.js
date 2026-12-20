/**
 * Backend Jira REST API v3 service using `@forge/api` (`api.asUser()`).
 *
 * Using `.asUser()` ensures Jira enforces the calling user's own project and
 * issue permissions automatically on every API call.
 *
 * Note: For issue search we use the enhanced JQL endpoint
 * `POST /rest/api/3/search/jql` with cursor pagination (`nextPageToken`) and
 * explicit `fields`, because omitting `fields` on `/search/jql` returns only `id`.
 */

import api, { route } from '@forge/api';
import {
  API_LIMITS,
  JIRA_PROJECT_KEY_REGEX,
  JIRA_RELEASE_ISSUE_FIELDS,
} from '../core/constants.js';
import {
  normalizeIssue,
  normalizeProject,
  normalizeVersion,
  parseJiraErrorResponse,
  resolveTrustedJiraSiteUrl,
} from '../core/jira-normalizer.js';

/**
 * Retrieve the trusted Jira Cloud site base origin from authoritative Jira
 * `/rest/api/3/serverInfo` and Forge invocation `context.siteUrl`.
 *
 * Frontend-supplied `payload.siteUrl` MUST NEVER be passed here.
 */
export async function getSiteBaseUrl(contextSiteUrl = null) {
  let serverInfoBaseUrl = null;
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/serverInfo`);
    if (res.ok) {
      const info = await res.json();
      if (info?.baseUrl) {
        serverInfoBaseUrl = String(info.baseUrl);
      }
    }
  } catch {
    // Non-fatal: falls back to validated Forge context.siteUrl (*.atlassian.net only).
  }
  return resolveTrustedJiraSiteUrl({
    contextSiteUrl,
    serverInfoBaseUrl,
  });
}

/**
 * Fetch all Jira projects visible to the current user (paginated).
 */
export async function fetchAllProjects() {
  const projects = [];
  let startAt = 0;
  let pageCount = 0;
  let truncated = false;
  const maxResults = 50;

  while (pageCount < API_LIMITS.MAX_PROJECTS_PAGES) {
    const response = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}&orderBy=name`
      );

    if (!response.ok) {
      throw new Error(await parseJiraErrorResponse(response));
    }

    const data = await response.json();
    const batch = Array.isArray(data.values) ? data.values : [];
    for (const raw of batch) {
      const normalized = normalizeProject(raw);
      if (normalized) projects.push(normalized);
    }

    pageCount += 1;
    if (data.isLast === true || batch.length < maxResults) {
      break;
    }
    startAt += batch.length;
    if (pageCount >= API_LIMITS.MAX_PROJECTS_PAGES) {
      truncated = true;
    }
  }

  return { projects, truncated };
}

/**
 * Fetch one Jira project by key or ID.
 */
export async function fetchProject(projectIdOrKey) {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/project/${projectIdOrKey}`);

  if (!response.ok) {
    throw new Error(await parseJiraErrorResponse(response));
  }

  const raw = await response.json();
  return normalizeProject(raw);
}

/**
 * Fetch all versions/releases for a Jira project (paginated).
 */
export async function fetchProjectVersions(projectIdOrKey) {
  const versions = [];
  let startAt = 0;
  let pageCount = 0;
  let truncated = false;
  const maxResults = 50;

  while (pageCount < API_LIMITS.MAX_VERSIONS_PAGES) {
    const response = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/project/${projectIdOrKey}/version?startAt=${startAt}&maxResults=${maxResults}&orderBy=name`
      );

    if (!response.ok) {
      throw new Error(await parseJiraErrorResponse(response));
    }

    const data = await response.json();
    const batch = Array.isArray(data.values) ? data.values : [];
    for (const raw of batch) {
      const normalized = normalizeVersion(raw);
      if (normalized) versions.push(normalized);
    }

    pageCount += 1;
    if (data.isLast === true || batch.length < maxResults) {
      break;
    }
    startAt += batch.length;
    if (pageCount >= API_LIMITS.MAX_VERSIONS_PAGES) {
      truncated = true;
    }
  }

  return { versions, truncated };
}

/**
 * Fetch all Jira issues assigned to a specific release version via enhanced JQL search.
 * Uses numeric versionId to avoid issues with special characters or duplicate names.
 */
export async function fetchReleaseIssues(projectKey, versionId, contextSiteUrl = null) {
  const safeProjectKey = String(projectKey || '').trim().toUpperCase();
  const numericVersionId = String(versionId || '').trim();
  if (!JIRA_PROJECT_KEY_REGEX.test(safeProjectKey) || !/^\d+$/.test(numericVersionId)) {
    throw new Error('A valid Jira project key and numeric release version ID are required.');
  }

  const jql = `project = "${safeProjectKey}" AND fixVersion = ${numericVersionId} ORDER BY priority DESC, updated DESC`;
  const resolvedSiteUrl = await getSiteBaseUrl(contextSiteUrl);

  const issues = [];
  let nextPageToken = undefined;
  let pageCount = 0;
  let truncated = false;

  while (pageCount < API_LIMITS.MAX_ISSUE_PAGES) {
    const payload = {
      jql,
      maxResults: 100,
      fields: JIRA_RELEASE_ISSUE_FIELDS,
    };
    // Crucial: never send nextPageToken: null on the initial request.
    if (nextPageToken) {
      payload.nextPageToken = nextPageToken;
    }

    const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new Error(await parseJiraErrorResponse(response));
    }

    const data = await response.json();
    const batch = Array.isArray(data.issues) ? data.issues : [];
    for (const raw of batch) {
      const normalized = normalizeIssue(raw, resolvedSiteUrl, resolvedSiteUrl);
      if (normalized) issues.push(normalized);
    }

    pageCount += 1;
    if (data.isLast === true || !data.nextPageToken) {
      break;
    }
    nextPageToken = data.nextPageToken;
    if (pageCount >= API_LIMITS.MAX_ISSUE_PAGES) {
      truncated = true;
    }
  }

  return { issues, truncated, siteUrl: resolvedSiteUrl };
}

/**
 * Fetch a single Jira issue with all fields needed for the Issue Panel and Rovo Agent.
 */
export async function fetchIssue(issueKey, contextSiteUrl = null) {
  const cleanKey = String(issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(cleanKey)) {
    throw new Error('A valid Jira issue key (e.g., PROJ-123) is required.');
  }

  const resolvedSiteUrl = await getSiteBaseUrl(contextSiteUrl);

  const response = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/issue/${cleanKey}?fields=summary,status,priority,assignee,issuetype,duedate,issuelinks,fixVersions,labels,updated,project`
    );

  if (!response.ok) {
    throw new Error(await parseJiraErrorResponse(response));
  }

  const raw = await response.json();
  return normalizeIssue(raw, resolvedSiteUrl, resolvedSiteUrl);
}
