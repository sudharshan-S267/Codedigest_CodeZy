/**
 * Pure Jira data normalization utilities.
 *
 * These helpers convert raw Jira Cloud REST API v3 responses into predictable,
 * minimal objects so the risk engine, frontend UI, issue panel, and Rovo
 * actions never depend on fragile nested Jira JSON paths.
 */

/**
 * Validate that a URL uses http/https before rendering it as a clickable link.
 * Protects users against malformed or unexpected URI schemes (e.g. javascript:).
 */
export function sanitizeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const ATLASSIAN_CLOUD_HOST_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.atlassian\.net$/i;
const JIRA_ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]*-\d+$/i;

/**
 * Validate a candidate Jira site base URL and return its clean HTTPS origin.
 *
 * SECURITY RULES (M-3 remediation):
 * - Only `https:` is allowed (blocks `http:`, `javascript:`, `data:`, etc.).
 * - Rejects URLs containing embedded userinfo (`user:pass@host`).
 * - Strips/returns origin only (never carries over injected path/query/hash).
 * - When `trustedOrigin` is supplied (for example from Jira `/rest/api/3/serverInfo`),
 *   the candidate origin MUST match it exactly (supports custom enterprise domains safely).
 * - Without `trustedOrigin`, requires a valid `*.atlassian.net` hostname.
 */
export function validateTrustedJiraSiteUrl(rawUrl, trustedOrigin = null) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }

  // Reject unexpected query strings or fragments on a site base URL
  if (parsed.search || parsed.hash) {
    return null;
  }

  if (trustedOrigin) {
    let trustedParsed;
    try {
      trustedParsed = new URL(String(trustedOrigin).trim());
    } catch {
      return null;
    }
    if (trustedParsed.protocol !== 'https:' || trustedParsed.username || trustedParsed.password) {
      return null;
    }
    return parsed.origin.toLowerCase() === trustedParsed.origin.toLowerCase()
      ? trustedParsed.origin
      : null;
  }

  if (!ATLASSIAN_CLOUD_HOST_REGEX.test(parsed.hostname)) {
    return null;
  }

  return parsed.origin;
}

/**
 * Resolve the single trusted Jira base origin from authoritative Forge backend
 * sources (`serverInfo.baseUrl` and Forge invocation `context.siteUrl`).
 *
 * Frontend-supplied `payload.siteUrl` MUST NEVER be passed into this helper.
 */
export function resolveTrustedJiraSiteUrl({ contextSiteUrl = null, serverInfoBaseUrl = null } = {}) {
  const cleanServerOrigin = serverInfoBaseUrl
    ? validateTrustedJiraSiteUrl(serverInfoBaseUrl, serverInfoBaseUrl)
    : null;

  if (cleanServerOrigin) {
    // Prefer Jira's own serverInfo origin; ignore any mismatching context URL.
    return cleanServerOrigin;
  }

  // Fallback when serverInfo is unavailable: trust context.siteUrl only if it is
  // a valid HTTPS *.atlassian.net origin.
  return validateTrustedJiraSiteUrl(contextSiteUrl);
}

/**
 * Build a safe Jira browse URL for an issue key using a validated Jira site origin.
 */
export function buildJiraIssueUrl(siteUrl, issueKey, trustedOrigin = null) {
  if (!siteUrl || !issueKey || typeof issueKey !== 'string') {
    return null;
  }
  const cleanKey = issueKey.trim().toUpperCase();
  if (!JIRA_ISSUE_KEY_REGEX.test(cleanKey)) {
    return null;
  }
  const cleanOrigin = validateTrustedJiraSiteUrl(siteUrl, trustedOrigin);
  if (!cleanOrigin) {
    return null;
  }
  const safeKey = encodeURIComponent(cleanKey);
  return sanitizeHttpUrl(`${cleanOrigin}/browse/${safeKey}`);
}

/**
 * Normalize a Jira project from /rest/api/3/project/search.
 */
export function normalizeProject(raw) {
  if (!raw) return null;
  return {
    id: String(raw.id || ''),
    key: String(raw.key || ''),
    name: String(raw.name || raw.key || 'Unnamed Project'),
    projectTypeKey: raw.projectTypeKey || null,
    style: raw.style || null,
    archived: Boolean(raw.archived),
  };
}

/**
 * Normalize a Jira project version (release) from /rest/api/3/project/{id}/version.
 */
export function normalizeVersion(raw) {
  if (!raw) return null;
  let status = 'unreleased';
  if (raw.archived) {
    status = 'archived';
  } else if (raw.released) {
    status = 'released';
  }

  return {
    id: String(raw.id || ''),
    name: String(raw.name || 'Unnamed Release'),
    description: raw.description ? String(raw.description) : '',
    status,
    released: Boolean(raw.released),
    archived: Boolean(raw.archived),
    startDate: raw.startDate || null,
    releaseDate: raw.releaseDate || null,
    overdue: Boolean(raw.overdue),
    projectId: raw.projectId != null ? String(raw.projectId) : null,
  };
}

/**
 * Return true when a Jira status belongs to the "done" category.
 * Using `statusCategory.key` is much more reliable than string-matching status
 * names, which teams frequently customize (e.g., "Shipped", "Closed", "Live").
 */
export function isDoneStatus(statusObj) {
  if (!statusObj) return false;
  const categoryKey = String(statusObj.statusCategory?.key || '').toLowerCase();
  if (categoryKey) {
    return categoryKey === 'done';
  }
  const fallbackName = String(statusObj.name || '').toLowerCase();
  return ['done', 'closed', 'resolved', 'released', 'completed'].includes(fallbackName);
}

/**
 * Extract real Jira dependency / blocker links from `fields.issuelinks`.
 *
 * In Jira:
 * - An inward link whose type.inward mentions "block" (e.g., "is blocked by")
 *   means THIS issue is blocked by `link.inwardIssue`.
 * - An outward link whose type.outward mentions "block" (e.g., "blocks")
 *   means THIS issue blocks `link.outwardIssue`.
 */
export function extractDependencyLinks(issueLinks, siteUrl, trustedOrigin = null) {
  if (!Array.isArray(issueLinks) || issueLinks.length === 0) {
    return {
      blockedBy: [],
      blocks: [],
      otherLinks: [],
    };
  }

  const blockedBy = [];
  const blocks = [];
  const otherLinks = [];

  for (const link of issueLinks) {
    if (!link || !link.type) continue;
    const inwardLabel = String(link.type.inward || '').toLowerCase();
    const outwardLabel = String(link.type.outward || '').toLowerCase();

    if (link.inwardIssue) {
      const target = link.inwardIssue;
      const statusObj = target.fields?.status || null;
      const entry = {
        key: String(target.key || ''),
        summary: String(target.fields?.summary || ''),
        status: String(statusObj?.name || 'Unknown'),
        statusCategory: String(statusObj?.statusCategory?.key || 'undefined'),
        isResolved: isDoneStatus(statusObj),
        relation: String(link.type.inward || 'relates to'),
        url: buildJiraIssueUrl(siteUrl, target.key, trustedOrigin),
      };

      if (inwardLabel.includes('block')) {
        blockedBy.push(entry);
      } else {
        otherLinks.push(entry);
      }
    }

    if (link.outwardIssue) {
      const target = link.outwardIssue;
      const statusObj = target.fields?.status || null;
      const entry = {
        key: String(target.key || ''),
        summary: String(target.fields?.summary || ''),
        status: String(statusObj?.name || 'Unknown'),
        statusCategory: String(statusObj?.statusCategory?.key || 'undefined'),
        isResolved: isDoneStatus(statusObj),
        relation: String(link.type.outward || 'relates to'),
        url: buildJiraIssueUrl(siteUrl, target.key, trustedOrigin),
      };

      if (outwardLabel.includes('block')) {
        blocks.push(entry);
      } else {
        otherLinks.push(entry);
      }
    }
  }

  return { blockedBy, blocks, otherLinks };
}

/**
 * Normalize a Jira issue returned by /rest/api/3/search/jql or /rest/api/3/issue/{key}.
 */
export function normalizeIssue(raw, siteUrl, trustedOrigin = null) {
  if (!raw || !raw.key) return null;
  const fields = raw.fields || {};
  const statusObj = fields.status || null;
  const dependencies = extractDependencyLinks(fields.issuelinks, siteUrl, trustedOrigin);
  const fixVersions = Array.isArray(fields.fixVersions)
    ? fields.fixVersions.map(normalizeVersion).filter(Boolean)
    : [];

  return {
    id: String(raw.id || ''),
    key: String(raw.key),
    summary: String(fields.summary || 'No summary'),
    issueType: String(fields.issuetype?.name || 'Issue'),
    status: String(statusObj?.name || 'Unknown'),
    statusCategory: String(statusObj?.statusCategory?.key || 'undefined'),
    isResolved: isDoneStatus(statusObj),
    priority: String(fields.priority?.name || 'None'),
    assignee: fields.assignee?.displayName ? String(fields.assignee.displayName) : null,
    dueDate: fields.duedate || null,
    labels: Array.isArray(fields.labels) ? fields.labels.map(String) : [],
    projectKey: String(fields.project?.key || raw.key.split('-')[0] || ''),
    updated: fields.updated || null,
    fixVersions,
    dependencies,
    url: buildJiraIssueUrl(siteUrl, raw.key, trustedOrigin),
  };
}

/**
 * Parse a Jira REST API error response into a clear, beginner-friendly message.
 */
export async function parseJiraErrorResponse(response) {
  const status = response?.status;
  let detail = '';

  try {
    const body = await response.json();
    if (Array.isArray(body?.errorMessages) && body.errorMessages.length > 0) {
      detail = body.errorMessages.join(' ');
    } else if (body?.errors && typeof body.errors === 'object') {
      detail = Object.values(body.errors).join(' ');
    } else if (body?.message) {
      detail = String(body.message);
    }
  } catch {
    // Non-JSON error body; fall back to status-based message below.
  }

  if (status === 401) {
    return 'Jira authentication failed (HTTP 401). Please refresh the page or check app installation.';
  }
  if (status === 403) {
    return detail
      ? `Permission denied by Jira (HTTP 403): ${detail}`
      : 'Permission denied by Jira (HTTP 403). You may lack Browse Projects permission for this project.';
  }
  if (status === 404) {
    return detail
      ? `Jira resource not found (HTTP 404): ${detail}`
      : 'The requested Jira project, release, or issue could not be found (HTTP 404).';
  }
  if (status === 429) {
    return 'Jira rate limit reached (HTTP 429). Please wait a moment and try again.';
  }

  return detail
    ? `Jira returned HTTP ${status}: ${detail}`
    : `Jira returned HTTP ${status || 'error'}.`;
}
