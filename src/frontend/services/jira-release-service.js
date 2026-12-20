/**
 * Frontend Jira REST API helper using `@forge/bridge`'s `requestJira`.
 *
 * Used for fast, direct user-scoped loading of Jira projects, releases, and
 * release issues (also works even before a manifest upgrade when tunneling).
 */

import { requestJira } from '@forge/bridge';
import {
  API_LIMITS,
  JIRA_PROJECT_KEY_REGEX,
  JIRA_RELEASE_ISSUE_FIELDS,
} from '../../core/constants.js';
import {
  normalizeIssue,
  normalizeProject,
  normalizeVersion,
  parseJiraErrorResponse,
} from '../../core/jira-normalizer.js';

export async function fetchAllProjectsClient() {
  const projects = [];
  let startAt = 0;
  let pageCount = 0;
  let truncated = false;
  const maxResults = 50;

  while (pageCount < API_LIMITS.MAX_PROJECTS_PAGES) {
    const response = await requestJira(
      `/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}&orderBy=name`
    );

    if (!response.ok) {
      throw new Error(await parseJiraErrorResponse(response));
    }

    const result = await response.json();
    const batch = Array.isArray(result.values) ? result.values : [];
    for (const raw of batch) {
      const normalized = normalizeProject(raw);
      if (normalized) projects.push(normalized);
    }

    pageCount += 1;
    if (result.isLast === true || batch.length < maxResults) {
      break;
    }
    startAt += batch.length;
    if (pageCount >= API_LIMITS.MAX_PROJECTS_PAGES) {
      truncated = true;
    }
  }

  return { projects, truncated };
}

export async function fetchProjectVersionsClient(projectIdOrKey) {
  const versions = [];
  let startAt = 0;
  let pageCount = 0;
  let truncated = false;
  const maxResults = 50;

  while (pageCount < API_LIMITS.MAX_VERSIONS_PAGES) {
    const response = await requestJira(
      `/rest/api/3/project/${encodeURIComponent(projectIdOrKey)}/version?startAt=${startAt}&maxResults=${maxResults}&orderBy=name`
    );

    if (!response.ok) {
      throw new Error(await parseJiraErrorResponse(response));
    }

    const result = await response.json();
    const batch = Array.isArray(result.values) ? result.values : [];
    for (const raw of batch) {
      const normalized = normalizeVersion(raw);
      if (normalized) versions.push(normalized);
    }

    pageCount += 1;
    if (result.isLast === true || batch.length < maxResults) {
      break;
    }
    startAt += batch.length;
    if (pageCount >= API_LIMITS.MAX_VERSIONS_PAGES) {
      truncated = true;
    }
  }

  return { versions, truncated };
}

export async function fetchReleaseIssuesClient(projectKey, versionId, siteUrl = null) {
  const safeProjectKey = String(projectKey || '').trim().toUpperCase();
  const numericVersionId = String(versionId || '').trim();
  if (!JIRA_PROJECT_KEY_REGEX.test(safeProjectKey) || !/^\d+$/.test(numericVersionId)) {
    throw new Error('A valid Jira project key and release version ID are required.');
  }

  const jql = `project = "${safeProjectKey}" AND fixVersion = ${numericVersionId} ORDER BY priority DESC, updated DESC`;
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
    if (nextPageToken) {
      payload.nextPageToken = nextPageToken;
    }

    const response = await requestJira('/rest/api/3/search/jql', {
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

    const result = await response.json();
    const batch = Array.isArray(result.issues) ? result.issues : [];
    for (const raw of batch) {
      const normalized = normalizeIssue(raw, siteUrl);
      if (normalized) issues.push(normalized);
    }

    pageCount += 1;
    if (result.isLast === true || !result.nextPageToken) {
      break;
    }
    nextPageToken = result.nextPageToken;
    if (pageCount >= API_LIMITS.MAX_ISSUE_PAGES) {
      truncated = true;
    }
  }

  return { issues, truncated };
}
