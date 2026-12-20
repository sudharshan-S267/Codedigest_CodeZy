/**
 * Backend GitHub REST API service + pure Jira-issue-to-PR matching helpers.
 *
 * SECURITY & INTEGRITY:
 * - Reads `process.env.GITHUB_TOKEN` only on the backend (never hardcoded or sent to UI).
 * - Never assumes a Jira issue is connected to a PR unless an exact issue key
 *   boundary match (e.g., PROJ-12, NOT PROJ-120) is found in real GitHub data.
 * - Handles missing repo config, private repos without token, rate limits, and
 *   network failures honestly without inventing fake development activity.
 */

import { fetch as forgeFetch } from '@forge/api';
import {
  API_LIMITS,
  GITHUB_STATUS,
  JIRA_PROJECT_KEY_REGEX,
  TEST_EVIDENCE_REGEX,
} from '../core/constants.js';
import { sanitizeHttpUrl } from '../core/jira-normalizer.js';
import { checkGithubOwnerAllowlist, parseRepoSlug } from './config-service.js';

/**
 * Authorize whether a caller may test a given GitHub repository connection.
 *
 * SECURITY RULES (H-1 remediation):
 * - A valid `projectKey` is always mandatory.
 * - The user must hold `BROWSE_PROJECTS` for that Jira project.
 * - Ordinary (non-admin) users may test ONLY the already-saved repository
 *   mapping for that project.
 * - Testing a new or changed repository mapping requires `ADMINISTER_PROJECTS`.
 * - Every target repository must pass strict slug validation AND the backend
 *   `GITHUB_ALLOWED_OWNERS` allowlist (fail-closed when `GITHUB_TOKEN` is set).
 */
export function authorizeGithubRepoTest({
  projectKey,
  requestedRepo = '',
  savedRepo = null,
  permissions = null,
  env = process.env,
}) {
  const cleanProject = String(projectKey || '').trim().toUpperCase();
  if (!JIRA_PROJECT_KEY_REGEX.test(cleanProject)) {
    return {
      allowed: false,
      code: 'INVALID_PROJECT_KEY',
      error: 'A valid Jira project key is required to test a GitHub connection.',
    };
  }

  if (!permissions || permissions.BROWSE_PROJECTS !== true) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      error: `You do not have Browse Projects permission for ${cleanProject}.`,
    };
  }

  const savedNormalized = savedRepo ? parseRepoSlug(savedRepo) : null;
  const hasRequestedRepo =
    requestedRepo !== null &&
    requestedRepo !== undefined &&
    String(requestedRepo).trim() !== '';

  let targetRepo = null;
  let isSavedRepo = false;

  if (hasRequestedRepo) {
    const requestedNormalized = parseRepoSlug(String(requestedRepo));
    if (!requestedNormalized) {
      return {
        allowed: false,
        code: 'INVALID_REPO',
        error: 'Invalid GitHub repository format. Use "owner/repo" (e.g., "octocat/hello-world").',
      };
    }

    isSavedRepo =
      Boolean(savedNormalized) &&
      requestedNormalized.toLowerCase() === savedNormalized.toLowerCase();

    if (!isSavedRepo && permissions.ADMINISTER_PROJECTS !== true) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        error:
          'Only Jira project administrators can test a new or changed GitHub repository mapping.',
      };
    }

    targetRepo = isSavedRepo ? savedNormalized : requestedNormalized;
  } else {
    if (!savedNormalized) {
      return {
        allowed: false,
        code: 'NOT_CONFIGURED',
        error: `No GitHub repository is mapped to ${cleanProject} yet.`,
      };
    }
    targetRepo = savedNormalized;
    isSavedRepo = true;
  }

  const allowCheck = checkGithubOwnerAllowlist(targetRepo, env);
  if (!allowCheck.allowed) {
    return {
      allowed: false,
      code: allowCheck.code,
      error: allowCheck.reason,
    };
  }

  return {
    allowed: true,
    repo: allowCheck.repo,
    isSavedRepo,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const MATCH_STRENGTH = {
  STRONG: 'strong',
  MEDIUM: 'medium',
  WEAK: 'weak',
};

const MATCH_SOURCE_PRIORITY = ['branch', 'title', 'commit', 'body'];
const TRUSTED_AUTHOR_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const CLOSING_LINK_VERB_REGEX =
  /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|refs?|references?|implements?|addresses?)\b[^.!?\n]{0,45}$/i;
const NEGATION_OR_REVERT_REGEX =
  /\b(?:not|doesn['’]t|does\s+not|don['’]t|do\s+not|didn['’]t|did\s+not|won['’]t|will\s+not|unrelated(?:\s+to)?|revert(?:s|ed|ing)?|undo(?:es|ing)?|without|no\s+longer|follow[- ]?up(?:\s+(?:to|after|on))?|after|deferred(?:\s+from)?|superseded\s+by)\b/i;

function analyzeMatchContext(text, matchIndex) {
  const lineStart = text.lastIndexOf('\n', Math.max(0, matchIndex - 1)) + 1;
  const windowStart = Math.max(lineStart, matchIndex - 60);
  const prefix = text.slice(windowStart, matchIndex);

  const negated = NEGATION_OR_REVERT_REGEX.test(prefix);
  const hasClosingVerb = !negated && CLOSING_LINK_VERB_REGEX.test(prefix);

  return { negated, hasClosingVerb };
}

/**
 * Extract detailed Jira issue mentions from text along with casing, closing-verb,
 * and negation/revert context for M-5 evidence-strength classification.
 */
export function extractIssueMatchMentions(text, projectKey, { source = 'body' } = {}) {
  if (!text || typeof text !== 'string' || !projectKey) {
    return [];
  }
  const cleanProject = String(projectKey).trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*$/.test(cleanProject)) {
    return [];
  }

  const regex = new RegExp(
    `(?:^|[^A-Za-z0-9_])(${escapeRegex(cleanProject)}-\\d+)(?![A-Za-z0-9])`,
    'gi'
  );
  const mentions = [];
  let match = regex.exec(text);
  while (match !== null) {
    const rawToken = match[1];
    const tokenOffset = match.index + match[0].length - rawToken.length;
    const isExactUppercase = rawToken === rawToken.toUpperCase();
    const { negated, hasClosingVerb } = analyzeMatchContext(text, tokenOffset);

    // Avoid prose false positives like "http code-404" or "zip code-12" in
    // commit/body text when lowercase appears without an explicit closing verb.
    if (
      !isExactUppercase &&
      (source === 'body' || source === 'commit') &&
      !hasClosingVerb
    ) {
      match = regex.exec(text);
      continue;
    }

    mentions.push({
      key: rawToken.toUpperCase(),
      raw: rawToken,
      source,
      isExactUppercase,
      hasClosingVerb,
      negated,
    });
    match = regex.exec(text);
  }
  return mentions;
}

/**
 * Extract unique Jira issue keys belonging to `projectKey` from arbitrary text.
 * Uses strict alphanumeric boundaries so `APP-1` never matches `APP-10` or `XAPP-1`.
 */
export function extractIssueKeysFromText(text, projectKey) {
  if (!text || typeof text !== 'string' || !projectKey) {
    return [];
  }
  const cleanProject = String(projectKey).trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*$/.test(cleanProject)) {
    return [];
  }

  const regex = new RegExp(`(?:^|[^A-Za-z0-9_])(${escapeRegex(cleanProject)}-\\d+)(?![A-Za-z0-9])`, 'gi');
  const keys = new Set();
  let match = regex.exec(text);
  while (match !== null) {
    keys.add(match[1].toUpperCase());
    match = regex.exec(text);
  }
  return Array.from(keys);
}

function scoreMentionStrength(mention) {
  if (mention.negated) return MATCH_STRENGTH.WEAK;
  if ((mention.source === 'branch' || mention.source === 'title') && mention.isExactUppercase) {
    return MATCH_STRENGTH.STRONG;
  }
  if (mention.source === 'commit' && mention.isExactUppercase && mention.hasClosingVerb) {
    return MATCH_STRENGTH.STRONG;
  }
  if (mention.source === 'commit' && mention.isExactUppercase) {
    return MATCH_STRENGTH.MEDIUM;
  }
  if (mention.source === 'body' && mention.isExactUppercase && mention.hasClosingVerb) {
    return MATCH_STRENGTH.MEDIUM;
  }
  if ((mention.source === 'branch' || mention.source === 'title') && !mention.isExactUppercase) {
    return MATCH_STRENGTH.MEDIUM;
  }
  return MATCH_STRENGTH.WEAK;
}

function maxStrength(a, b) {
  const rank = { weak: 0, medium: 1, strong: 2 };
  return (rank[b] ?? 0) > (rank[a] ?? 0) ? b : a;
}

function classifyIssueMatchDetails(mentions, { isFork, authorAssociation, prState, merged }) {
  const orderedSources = MATCH_SOURCE_PRIORITY.filter((s) =>
    mentions.some((m) => m.source === s)
  );
  const nonNegated = mentions.filter((m) => !m.negated);
  const primaryPool = nonNegated.length > 0 ? nonNegated : mentions;
  const primarySource =
    MATCH_SOURCE_PRIORITY.find((s) => primaryPool.some((m) => m.source === s)) ||
    mentions[0].source;

  // Treat association as negated when no positive mention exists, or when the
  // highest-priority matching source itself expresses negation/revert context.
  const primaryMentions = mentions.filter((m) => m.source === primarySource);
  const negated =
    nonNegated.length === 0 ||
    primaryMentions.every((m) => m.negated);

  const untrustedFork =
    isFork === true && !TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation);
  const closedUnmerged = prState === 'closed' && merged !== true;

  let strength = MATCH_STRENGTH.WEAK;
  if (!negated && !untrustedFork && !closedUnmerged) {
    for (const mention of nonNegated) {
      strength = maxStrength(strength, scoreMentionStrength(mention));
    }
  }

  return {
    primarySource,
    sources: orderedSources,
    strength,
    isFork,
    authorAssociation,
    negated,
    prState,
    merged,
  };
}

/**
 * Match normalized GitHub PRs to a known set of Jira issue keys.
 * Preserves backward-compatible `matchedByIssue` and `matchSources`, and adds
 * structured `matchDetails` and `matchStrength` per issue key.
 */
export function matchPullRequestsToIssues(pullRequests, issueKeys, projectKey) {
  const targetKeys = new Set(
    (Array.isArray(issueKeys) ? issueKeys : []).map((k) => String(k).toUpperCase())
  );
  const matchedByIssue = {};
  const matchedPrMap = new Map();

  for (const pr of Array.isArray(pullRequests) ? pullRequests : []) {
    const sources = [
      { source: 'branch', text: pr.headRef || '' },
      { source: 'title', text: pr.title || '' },
      { source: 'commit', text: (pr.commitMessages || []).join('\n') },
      { source: 'body', text: pr.body || '' },
    ];

    const mentionsByKey = new Map();
    for (const { source, text } of sources) {
      const mentions = extractIssueMatchMentions(text, projectKey, { source });
      for (const mention of mentions) {
        if (!targetKeys.has(mention.key)) continue;
        if (!mentionsByKey.has(mention.key)) {
          mentionsByKey.set(mention.key, []);
        }
        mentionsByKey.get(mention.key).push(mention);
      }
    }

    if (mentionsByKey.size === 0) continue;

    const prState = pr.state
      ? String(pr.state).toLowerCase()
      : pr.mergedAt
        ? 'merged'
        : 'open';
    const merged = Boolean(pr.mergedAt) || prState === 'merged';
    const isFork = Boolean(pr.isFork);
    const authorAssociation =
      typeof pr.authorAssociation === 'string' && pr.authorAssociation.trim()
        ? pr.authorAssociation.trim().toUpperCase()
        : 'UNKNOWN';

    const matchSources = {};
    const matchStrength = {};
    const matchDetails = {};

    for (const [key, mentions] of mentionsByKey.entries()) {
      const details = classifyIssueMatchDetails(mentions, {
        isFork,
        authorAssociation,
        prState,
        merged,
      });
      matchSources[key] = details.primarySource;
      matchStrength[key] = details.strength;
      matchDetails[key] = details;
    }

    const matchedKeys = Object.keys(matchSources);
    const enrichedPr = {
      ...pr,
      linkedIssueKeys: matchedKeys,
      matchSources,
      matchStrength,
      matchDetails,
    };
    matchedPrMap.set(pr.number, enrichedPr);

    for (const key of matchedKeys) {
      if (!matchedByIssue[key]) {
        matchedByIssue[key] = [];
      }
      matchedByIssue[key].push(enrichedPr);
    }
  }

  return {
    matchedByIssue,
    matchedPrs: Array.from(matchedPrMap.values()),
  };
}

const MAX_GITHUB_PR_PAGES = 2; // per_page=100 -> up to 200 PRs
const MAX_GITHUB_REVIEW_PAGES = 2; // per_page=100 -> up to 200 reviews/PR
const MAX_GITHUB_CHECK_RUN_PAGES = 2; // per_page=100 -> up to 200 check runs/PR
const GITHUB_PAGE_SIZE = 100;
const MAX_UNMATCHED_COMMIT_LOOKUPS = 5;
const GITHUB_REQUEST_CONCURRENCY = 5; // bounds concurrent GitHub requests to avoid secondary rate-limit bursts

async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, list.length));
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < list.length) {
      const current = nextIndex;
      nextIndex += 1;
      await worker(list[current], current);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
}

function getEnrichmentPriorityScore(pr) {
  const closedUnmerged = String(pr?.state || '').toLowerCase() === 'closed' && !pr?.mergedAt;
  const strengthRank = { strong: 2, medium: 1, weak: 0 };
  let bestStrength = 0;
  for (const strength of Object.values(pr?.matchStrength || {})) {
    bestStrength = Math.max(bestStrength, strengthRank[strength] ?? 0);
  }
  // Active/merged PRs always sort ahead of closed-unmerged PRs, then strongest match first.
  return (closedUnmerged ? 0 : 10) + bestStrength;
}

function getReviewTimestamp(review) {
  const raw = review?.submitted_at || review?.created_at || '';
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function getReviewActorKey(review, index) {
  const login = review?.user?.login;
  if (typeof login === 'string' && login.trim()) {
    return `login:${login.trim().toLowerCase()}`;
  }
  const userId = review?.user?.id;
  if (userId !== null && userId !== undefined && String(userId).trim() !== '') {
    return `id:${String(userId)}`;
  }
  // Missing reviewer identity: keep distinct per review so entries never collide
  const reviewId = review?.id !== null && review?.id !== undefined ? String(review.id) : String(index);
  return `anon:${reviewId}`;
}

/**
 * Summarize GitHub PR reviews into a single deterministic status.
 * Sorts chronologically by `submitted_at` before picking each reviewer's latest
 * meaningful state, and keeps missing reviewer identities distinct.
 * When `options.partialError` is true, returns `status: 'unknown'` so API
 * failures never masquerade as "zero reviews submitted".
 */
export function summarizeReviews(reviews, options = {}) {
  if (options?.partialError === true) {
    return {
      status: 'unknown',
      approvedCount: 0,
      changesRequestedCount: 0,
      totalReviews: 0,
      partialError: true,
      errorReason: options.errorReason || 'Review API request failed.',
    };
  }

  if (!Array.isArray(reviews) || reviews.length === 0) {
    return {
      status: 'pending',
      approvedCount: 0,
      changesRequestedCount: 0,
      totalReviews: 0,
      partialError: false,
    };
  }

  // Sort chronologically by submitted_at ascending (stable by original index on ties)
  const ordered = reviews
    .map((review, index) => ({
      review,
      index,
      timestamp: getReviewTimestamp(review),
    }))
    .sort((a, b) => {
      if (a.timestamp !== null && b.timestamp !== null && a.timestamp !== b.timestamp) {
        return a.timestamp - b.timestamp;
      }
      if (a.timestamp !== null && b.timestamp === null) return 1;
      if (a.timestamp === null && b.timestamp !== null) return -1;
      return a.index - b.index;
    });

  const latestByActor = new Map();
  for (const { review, index } of ordered) {
    const state = String(review?.state || '').toUpperCase();
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(state)) {
      const actorKey = getReviewActorKey(review, index);
      latestByActor.set(actorKey, state);
    }
  }

  let approvedCount = 0;
  let changesRequestedCount = 0;
  for (const state of latestByActor.values()) {
    if (state === 'APPROVED') approvedCount += 1;
    if (state === 'CHANGES_REQUESTED') changesRequestedCount += 1;
  }

  let status = 'pending';
  if (changesRequestedCount > 0) {
    status = 'changes_requested';
  } else if (approvedCount > 0) {
    status = 'approved';
  }

  return {
    status,
    approvedCount,
    changesRequestedCount,
    totalReviews: reviews.length,
    partialError: false,
  };
}

function getCheckRunRecency(run, index) {
  const rawTs = run?.completed_at || run?.started_at || '';
  const ts = rawTs ? Date.parse(rawTs) : NaN;
  const numericId = Number(run?.id);
  return {
    ts: Number.isFinite(ts) ? ts : -1,
    id: Number.isFinite(numericId) ? numericId : -1,
    index,
  };
}

function isMoreRecentCheckRun(candidate, current) {
  if (candidate.ts !== current.ts) return candidate.ts > current.ts;
  if (candidate.id !== current.id) return candidate.id > current.id;
  return candidate.index > current.index;
}

/**
 * Combine GitHub Check Runs and legacy Commit Statuses into one clear CI summary.
 * Selects only the latest check run per check name so re-runs replace stale failures.
 * Never reports overall `success` or `pending` when a CI source request failed.
 */
export function summarizeChecks(checkRunsData, commitStatusData, options = {}) {
  const checkRunsFailed = Boolean(options?.checkRunsFailed);
  const statusesFailed = Boolean(options?.statusesFailed);
  const partialError = checkRunsFailed || statusesFailed;
  const unavailableSources = [];
  if (checkRunsFailed) unavailableSources.push('check_runs');
  if (statusesFailed) unavailableSources.push('commit_statuses');

  const rawCheckRuns = Array.isArray(checkRunsData?.check_runs) ? checkRunsData.check_runs : [];
  const statuses = Array.isArray(commitStatusData?.statuses) ? commitStatusData.statuses : [];

  // Deduplicate check runs by name, keeping the latest run only
  const latestCheckRunsByName = new Map();
  for (let i = 0; i < rawCheckRuns.length; i += 1) {
    const run = rawCheckRuns[i];
    const name = String(run?.name || 'Check').trim() || 'Check';
    const recency = getCheckRunRecency(run, i);
    const existing = latestCheckRunsByName.get(name);
    if (!existing || isMoreRecentCheckRun(recency, existing.recency)) {
      latestCheckRunsByName.set(name, { run, name, recency });
    }
  }
  const checkRuns = Array.from(latestCheckRunsByName.values());

  if (checkRuns.length === 0 && statuses.length === 0) {
    return {
      status: 'unknown',
      totalChecks: 0,
      failedNames: [],
      passedNames: [],
      pendingNames: [],
      testCheckNames: [],
      partialError,
      ...(unavailableSources.length > 0 ? { unavailableSources } : {}),
    };
  }

  const failedNames = [];
  const passedNames = [];
  const pendingNames = [];
  const testCheckNames = [];

  for (const { run, name } of checkRuns) {
    const conclusion = String(run?.conclusion || '').toLowerCase();
    const state = String(run?.status || '').toLowerCase();

    if (TEST_EVIDENCE_REGEX.test(name)) {
      testCheckNames.push(name);
    }

    if (state !== 'completed') {
      pendingNames.push(name);
    } else if (['failure', 'timed_out', 'action_required', 'startup_failure'].includes(conclusion)) {
      failedNames.push(name);
    } else if (['success', 'neutral', 'skipped'].includes(conclusion)) {
      passedNames.push(name);
    } else {
      failedNames.push(`${name} (${conclusion || 'unknown'})`);
    }
  }

  for (const st of statuses) {
    const name = String(st?.context || 'Status');
    const state = String(st?.state || '').toLowerCase();
    if (TEST_EVIDENCE_REGEX.test(name)) {
      testCheckNames.push(name);
    }
    if (state === 'failure' || state === 'error') {
      failedNames.push(name);
    } else if (state === 'pending') {
      pendingNames.push(name);
    } else if (state === 'success') {
      passedNames.push(name);
    }
  }

  // Honest status rule:
  // - Observed failures are always reported as 'failure'.
  // - If any CI source failed to load and no failure was observed, report 'unknown'
  //   so a failed check-run request never hides behind a passing commit status.
  let status = 'success';
  if (failedNames.length > 0) {
    status = 'failure';
  } else if (partialError) {
    status = 'unknown';
  } else if (pendingNames.length > 0) {
    status = 'pending';
  }

  return {
    status,
    totalChecks: checkRuns.length + statuses.length,
    failedNames: Array.from(new Set(failedNames)),
    passedNames: Array.from(new Set(passedNames)),
    pendingNames: Array.from(new Set(pendingNames)),
    testCheckNames: Array.from(new Set(testCheckNames)),
    partialError,
    ...(unavailableSources.length > 0 ? { unavailableSources } : {}),
  };
}

function buildGithubHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'CodeZy-AI-Release-Sentinel',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Execute a GitHub API request with AbortController timeout and guaranteed timer cleanup.
 * Always routes through `fetchImpl` when provided (including all sub-requests).
 */
async function executeGithubRequest(url, { headers, fetchImpl, timeoutMs = API_LIMITS.FETCH_TIMEOUT_MS }) {
  const activeFetch = fetchImpl || forgeFetch;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timerId = null;
  let timedOut = false;

  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      timedOut = true;
      if (controller) {
        try {
          controller.abort();
        } catch {
          // Ignore abort errors
        }
      }
      const err = new Error('GITHUB_TIMEOUT');
      err.code = 'GITHUB_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });

  try {
    const requestOptions = {
      method: 'GET',
      headers,
      ...(controller ? { signal: controller.signal } : {}),
    };
    const response = await Promise.race([activeFetch(url, requestOptions), timeoutPromise]);
    return { ok: true, response };
  } catch (err) {
    return {
      ok: false,
      timedOut: timedOut || err?.code === 'GITHUB_TIMEOUT' || err?.name === 'AbortError',
    };
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

function formatSafeWaitHint(headers) {
  const retryAfterRaw = headers?.get?.('retry-after');
  if (retryAfterRaw !== null && retryAfterRaw !== undefined && String(retryAfterRaw).trim() !== '') {
    const asNumber = Number(String(retryAfterRaw).trim());
    if (Number.isFinite(asNumber) && asNumber > 0) {
      const safeSeconds = Math.min(Math.ceil(asNumber), 86400);
      return `Retry after approximately ${safeSeconds} second(s).`;
    }
    const parsedDate = Date.parse(String(retryAfterRaw));
    if (Number.isFinite(parsedDate)) {
      const deltaSeconds = Math.max(1, Math.min(Math.ceil((parsedDate - Date.now()) / 1000), 86400));
      return `Retry after approximately ${deltaSeconds} second(s).`;
    }
  }

  const resetRaw = headers?.get?.('x-ratelimit-reset');
  if (resetRaw !== null && resetRaw !== undefined && String(resetRaw).trim() !== '') {
    const resetEpochSec = Number(String(resetRaw).trim());
    if (Number.isFinite(resetEpochSec) && resetEpochSec > 0) {
      const deltaSeconds = Math.max(1, Math.min(Math.ceil(resetEpochSec - Date.now() / 1000), 86400));
      return `Rate-limit window resets in approximately ${deltaSeconds} second(s).`;
    }
  }

  return 'Wait briefly before retrying.';
}

function hasNextPageLink(headers) {
  const linkHeader = headers?.get?.('link');
  if (!linkHeader || typeof linkHeader !== 'string') return false;
  return /rel\s*=\s*"next"/i.test(linkHeader);
}

function getNextPageUrl(headers) {
  const linkHeader = headers?.get?.('link');
  if (!linkHeader || typeof linkHeader !== 'string') return null;
  const match = linkHeader.match(/<([^>]+)>\s*;\s*rel\s*=\s*"next"/i);
  if (!match) return null;
  const candidate = match[1];
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' && parsed.hostname === 'api.github.com') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

async function isSecondaryRateLimitResponse(response) {
  if (response?.status !== 403) return false;
  const retryAfter = response.headers?.get?.('retry-after');
  if (retryAfter !== null && retryAfter !== undefined && String(retryAfter).trim() !== '') {
    return true;
  }
  // Inspect up to 2 KB of error body safely without ever returning raw text
  try {
    if (typeof response.text === 'function') {
      const snippet = (await response.text()).slice(0, 2048);
      return /secondary rate limit|abuse detection|exceeded a secondary/i.test(snippet);
    }
    if (typeof response.json === 'function') {
      const body = await response.json();
      const msg = String(body?.message || '').slice(0, 512);
      return /secondary rate limit|abuse detection|exceeded a secondary/i.test(msg);
    }
  } catch {
    // Ignore body read failures
  }
  return false;
}

async function explainGithubHttpError(response, hasToken, repo) {
  const status = response?.status;
  const remaining = response?.headers?.get?.('x-ratelimit-remaining');

  if (status === 401) {
    return {
      status: GITHUB_STATUS.TOKEN_REQUIRED,
      rateLimited: false,
      message: 'GitHub rejected the configured GITHUB_TOKEN (HTTP 401). Check that the token is valid and not expired.',
    };
  }
  if (status === 429) {
    const waitHint = formatSafeWaitHint(response.headers);
    return {
      status: GITHUB_STATUS.ERROR,
      rateLimited: true,
      message: `GitHub API rate limit reached (HTTP 429). ${waitHint}`,
    };
  }
  if (status === 403 && remaining === '0') {
    const waitHint = formatSafeWaitHint(response.headers);
    return {
      status: GITHUB_STATUS.ERROR,
      rateLimited: true,
      message: hasToken
        ? `GitHub API rate limit exceeded (HTTP 403). ${waitHint}`
        : `GitHub unauthenticated rate limit (60 req/hr) exceeded (HTTP 403). ${waitHint} Configure GITHUB_TOKEN on the backend for higher limits.`,
    };
  }
  if (status === 403 && (await isSecondaryRateLimitResponse(response))) {
    const waitHint = formatSafeWaitHint(response.headers);
    return {
      status: GITHUB_STATUS.ERROR,
      rateLimited: true,
      message: `GitHub API secondary rate limit reached (HTTP 403). ${waitHint}`,
    };
  }
  if (status === 403) {
    return {
      status: GITHUB_STATUS.TOKEN_REQUIRED,
      rateLimited: false,
      message: `Access forbidden for ${repo} (HTTP 403). Verify GITHUB_TOKEN has repo/pull_requests/checks read access.`,
    };
  }
  if (status === 404) {
    return {
      status: hasToken ? GITHUB_STATUS.ERROR : GITHUB_STATUS.TOKEN_REQUIRED,
      rateLimited: false,
      message: hasToken
        ? `Repository "${repo}" was not found or the token lacks access (HTTP 404).`
        : `Repository "${repo}" was not found publicly (HTTP 404). If it is private, set GITHUB_TOKEN on the backend.`,
    };
  }
  return {
    status: GITHUB_STATUS.ERROR,
    rateLimited: false,
    message: `GitHub returned HTTP ${status} while fetching evidence for ${repo}.`,
  };
}

function createEmptyDiagnostics() {
  return {
    partialFailure: false,
    rateLimited: false,
    failedCalls: 0,
    failedByEndpoint: {
      pulls: 0,
      commits: 0,
      reviews: 0,
      checkRuns: 0,
      statuses: 0,
    },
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
  };
}

async function fetchPaginatedGithubItems({
  initialUrl,
  extractItems,
  maxPages,
  perPage,
  headers,
  fetchImpl,
  timeoutMs,
  hasToken,
  repo,
}) {
  const items = [];
  let url = initialUrl;
  let page = 0;
  let truncated = false;

  while (url && page < maxPages) {
    const req = await executeGithubRequest(url, { headers, fetchImpl, timeoutMs });
    if (!req.ok) {
      return {
        ok: false,
        items,
        truncated: false,
        rateLimited: false,
        errorMessage: req.timedOut ? 'GitHub request timed out.' : 'GitHub request failed.',
      };
    }

    const res = req.response;
    if (!res.ok) {
      const err = await explainGithubHttpError(res, hasToken, repo);
      return {
        ok: false,
        items,
        truncated: false,
        httpStatus: res.status,
        rateLimited: Boolean(err.rateLimited),
        errorStatus: err.status,
        errorMessage: err.message,
      };
    }

    let data;
    try {
      data = await res.json();
    } catch {
      return {
        ok: false,
        items,
        truncated: false,
        rateLimited: false,
        errorMessage: 'GitHub returned an invalid JSON response.',
      };
    }

    const batch = extractItems(data);
    items.push(...batch);
    page += 1;

    const explicitNextUrl = getNextPageUrl(res.headers);
    const hasLinkNext = hasNextPageLink(res.headers);
    const maybeMore = hasLinkNext || batch.length >= perPage;

    if (!maybeMore) {
      url = null;
      break;
    }

    if (page >= maxPages) {
      truncated = true;
      url = null;
      break;
    }

    if (explicitNextUrl) {
      url = explicitNextUrl;
    } else if (batch.length >= perPage) {
      const nextUrlObj = new URL(url);
      nextUrlObj.searchParams.set('page', String(page + 1));
      url = nextUrlObj.toString();
    } else {
      url = null;
    }
  }

  return { ok: true, items, truncated, rateLimited: false, errorMessage: null };
}

/**
 * Lightweight connection check used by the Integrations tab.
 */
export async function testGithubConnection(repoInput, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || null;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? options.timeoutMs
    : API_LIMITS.FETCH_TIMEOUT_MS;

  const allowCheck = checkGithubOwnerAllowlist(repoInput, env);
  if (!allowCheck.allowed) {
    return {
      status: allowCheck.code === 'INVALID_REPO' ? GITHUB_STATUS.ERROR : GITHUB_STATUS.TOKEN_REQUIRED,
      code: allowCheck.code,
      repo: null,
      message: allowCheck.reason,
    };
  }

  const repo = allowCheck.repo;
  const token = String(env.GITHUB_TOKEN || '').trim() || null;
  const headers = buildGithubHeaders(token);

  const req = await executeGithubRequest(`https://api.github.com/repos/${repo}`, {
    headers,
    fetchImpl,
    timeoutMs,
  });

  if (!req.ok) {
    return {
      status: GITHUB_STATUS.ERROR,
      repo: null,
      message: req.timedOut
        ? 'GitHub connection test timed out.'
        : 'Unable to reach GitHub API.',
    };
  }

  const res = req.response;
  if (!res.ok) {
    const err = await explainGithubHttpError(res, Boolean(token), repo);
    return {
      status: err.status,
      rateLimited: err.rateLimited,
      repo: null,
      message: err.message,
    };
  }

  try {
    const data = await res.json();
    return {
      status: token ? GITHUB_STATUS.CONNECTED : GITHUB_STATUS.PUBLIC_ONLY,
      repo: data.full_name || repo,
      isPrivate: Boolean(data.private),
      defaultBranch: data.default_branch || null,
      repoUrl: sanitizeHttpUrl(data.html_url),
      message: token
        ? `Connected to ${data.full_name || repo} using backend GITHUB_TOKEN.`
        : `Reached public repository ${data.full_name || repo} without a token (60 req/hr limit applies).`,
    };
  } catch {
    return {
      status: GITHUB_STATUS.ERROR,
      repo: null,
      message: 'GitHub returned an invalid JSON response.',
    };
  }
}

/**
 * Fetch GitHub pull requests, commits, reviews, and CI check status, then match
 * them strictly against the Jira issue keys in the release.
 *
 * All sub-requests share `fetchImpl`, `AbortController` timeouts, rate-limit
 * short-circuiting, bounded pagination, and honest partial-failure diagnostics.
 */
export async function fetchGithubEvidence({ repo, projectKey, issueKeys }, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || null;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? options.timeoutMs
    : API_LIMITS.FETCH_TIMEOUT_MS;
  const maxPrPages = Number.isFinite(options.maxPrPages) ? options.maxPrPages : MAX_GITHUB_PR_PAGES;
  const maxReviewPages = Number.isFinite(options.maxReviewPages)
    ? options.maxReviewPages
    : MAX_GITHUB_REVIEW_PAGES;
  const maxCheckRunPages = Number.isFinite(options.maxCheckRunPages)
    ? options.maxCheckRunPages
    : MAX_GITHUB_CHECK_RUN_PAGES;
  const scanUnmatchedCommits = options.scanUnmatchedCommits !== false;

  const diagnostics = createEmptyDiagnostics();

  if (!repo || String(repo).trim() === '') {
    return {
      status: GITHUB_STATUS.NOT_CONFIGURED,
      message: 'No GitHub repository is linked to this Jira project yet.',
      repo: null,
      pullRequests: [],
      matchedByIssue: {},
      totalRepoPrsScanned: 0,
      diagnostics,
    };
  }

  const allowCheck = checkGithubOwnerAllowlist(repo, env);
  if (!allowCheck.allowed) {
    return {
      status: GITHUB_STATUS.ERROR,
      code: allowCheck.code,
      message: allowCheck.reason,
      repo: null,
      pullRequests: [],
      matchedByIssue: {},
      totalRepoPrsScanned: 0,
      diagnostics,
    };
  }

  const cleanRepo = allowCheck.repo;
  const token = String(env.GITHUB_TOKEN || '').trim() || null;
  const hasToken = Boolean(token);
  const headers = buildGithubHeaders(token);

  const recordFailure = (endpointKey, rateLimited, message) => {
    diagnostics.partialFailure = true;
    diagnostics.failedCalls += 1;
    diagnostics.failedByEndpoint[endpointKey] += 1;
    if (rateLimited) {
      diagnostics.rateLimited = true;
      if (!diagnostics.rateLimitMessage && message) {
        diagnostics.rateLimitMessage = message;
      }
    }
  };

  try {
    const prsResult = await fetchPaginatedGithubItems({
      initialUrl: `https://api.github.com/repos/${cleanRepo}/pulls?state=all&sort=updated&direction=desc&per_page=${GITHUB_PAGE_SIZE}`,
      extractItems: (data) => (Array.isArray(data) ? data : []),
      maxPages: maxPrPages,
      perPage: GITHUB_PAGE_SIZE,
      headers,
      fetchImpl,
      timeoutMs,
      hasToken,
      repo: cleanRepo,
    });

    if (!prsResult.ok) {
      recordFailure('pulls', prsResult.rateLimited, prsResult.errorMessage);
      return {
        status: prsResult.errorStatus || GITHUB_STATUS.ERROR,
        message: prsResult.errorMessage || `Unable to fetch pull requests for ${cleanRepo}.`,
        repo: cleanRepo,
        pullRequests: [],
        matchedByIssue: {},
        totalRepoPrsScanned: 0,
        diagnostics,
      };
    }

    if (prsResult.truncated) {
      diagnostics.truncated.prs = true;
    }

    const basePrs = prsResult.items.map((raw) => {
      const state = raw.merged_at ? 'merged' : String(raw.state || 'closed');
      const headRepoFullName = raw.head?.repo?.full_name || null;
      const baseRepoFullName = raw.base?.repo?.full_name || null;
      const isFork =
        raw.head?.repo?.fork === true ||
        Boolean(
          headRepoFullName &&
          baseRepoFullName &&
          headRepoFullName.toLowerCase() !== baseRepoFullName.toLowerCase()
        );
      const authorAssociation =
        typeof raw.author_association === 'string' && raw.author_association.trim()
          ? raw.author_association.trim().toUpperCase()
          : 'UNKNOWN';

      return {
        number: raw.number,
        title: String(raw.title || ''),
        body: raw.body ? String(raw.body).slice(0, 2000) : '',
        state,
        draft: Boolean(raw.draft),
        author: raw.user?.login || 'unknown',
        authorAssociation,
        isFork,
        headRef: raw.head?.ref || '',
        headSha: raw.head?.sha || '',
        baseRef: raw.base?.ref || '',
        updatedAt: raw.updated_at || null,
        mergedAt: raw.merged_at || null,
        url: sanitizeHttpUrl(raw.html_url),
        commitMessages: [],
        review: {
          status: 'unknown',
          approvedCount: 0,
          changesRequestedCount: 0,
          totalReviews: 0,
          partialError: false,
        },
        checks: {
          status: 'unknown',
          totalChecks: 0,
          failedNames: [],
          passedNames: [],
          pendingNames: [],
          testCheckNames: [],
          partialError: false,
        },
      };
    });

    // First pass: match PRs using branch/title/body (zero extra API calls)
    const firstPass = matchPullRequestsToIssues(basePrs, issueKeys, projectKey);
    const matchedNumbers = new Set(firstPass.matchedPrs.map((p) => p.number));

    // Only scan commits on unmatched PRs when there are still unmatched Jira issues
    const targetIssueKeys = (Array.isArray(issueKeys) ? issueKeys : []).map((k) =>
      String(k).toUpperCase()
    );
    const unmatchedIssueCount = targetIssueKeys.filter(
      (k) => !firstPass.matchedByIssue[k] || firstPass.matchedByIssue[k].length === 0
    ).length;

    const unmatchedCandidates =
      scanUnmatchedCommits && unmatchedIssueCount > 0
        ? basePrs
            .filter((p) => !matchedNumbers.has(p.number))
            .slice(0, Math.min(MAX_UNMATCHED_COMMIT_LOOKUPS, unmatchedIssueCount))
        : [];

    const commitLookupCandidates = [
      ...firstPass.matchedPrs,
      ...unmatchedCandidates,
    ].slice(0, API_LIMITS.MAX_GITHUB_CHECK_RUN_PRS);

    const byNumber = new Map(basePrs.map((p) => [p.number, p]));

    await mapWithConcurrency(
      commitLookupCandidates,
      GITHUB_REQUEST_CONCURRENCY,
      async (candidate) => {
        if (diagnostics.rateLimited) return;
        const target = byNumber.get(candidate.number);
        if (!target) return;
        const commitsRes = await fetchPaginatedGithubItems({
          initialUrl: `https://api.github.com/repos/${cleanRepo}/pulls/${target.number}/commits?per_page=${GITHUB_PAGE_SIZE}`,
          extractItems: (data) => (Array.isArray(data) ? data : []),
          maxPages: 1,
          perPage: GITHUB_PAGE_SIZE,
          headers,
          fetchImpl,
          timeoutMs,
          hasToken,
          repo: cleanRepo,
        });

        if (!commitsRes.ok) {
          recordFailure('commits', commitsRes.rateLimited, commitsRes.errorMessage);
          return;
        }
        if (commitsRes.truncated) {
          diagnostics.truncated.commits = true;
        }
        // Retain full commit messages (capped at 1000 chars) so commit-body trailers are scanned
        target.commitMessages = commitsRes.items
          .map((c) => String(c?.commit?.message || '').slice(0, 1000).trim())
          .filter(Boolean);
      }
    );

    // Final match pass including discovered commit messages
    const finalMatch = matchPullRequestsToIssues(
      Array.from(byNumber.values()),
      issueKeys,
      projectKey
    );

    // Prioritize active/merged strong-match PRs so weak/closed PRs cannot starve enrichment
    const prioritizedMatchedPrs = finalMatch.matchedPrs
      .map((pr, index) => ({ pr, index, priority: getEnrichmentPriorityScore(pr) }))
      .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.index - b.index))
      .map((entry) => entry.pr);

    // Fetch reviews and CI checks ONLY for matched PRs (bounded by MAX_GITHUB_CHECK_RUN_PRS)
    const enrichTargets = prioritizedMatchedPrs.slice(0, API_LIMITS.MAX_GITHUB_CHECK_RUN_PRS);
    if (prioritizedMatchedPrs.length > enrichTargets.length) {
      diagnostics.truncated.enrichTargets = true;
      diagnostics.skippedEnrichmentCount = prioritizedMatchedPrs.length - enrichTargets.length;
    }

    await mapWithConcurrency(
      enrichTargets,
      GITHUB_REQUEST_CONCURRENCY,
      async (pr) => {
        if (diagnostics.rateLimited) {
          pr.review = summarizeReviews(null, {
            partialError: true,
            errorReason: diagnostics.rateLimitMessage || 'Skipped due to GitHub rate limit.',
          });
          pr.checks = summarizeChecks(null, null, {
            checkRunsFailed: true,
            statusesFailed: true,
          });
          return;
        }

        // Reviews (bounded pagination, explicit partialError on failure)
        const reviewsRes = await fetchPaginatedGithubItems({
          initialUrl: `https://api.github.com/repos/${cleanRepo}/pulls/${pr.number}/reviews?per_page=${GITHUB_PAGE_SIZE}`,
          extractItems: (data) => (Array.isArray(data) ? data : []),
          maxPages: maxReviewPages,
          perPage: GITHUB_PAGE_SIZE,
          headers,
          fetchImpl,
          timeoutMs,
          hasToken,
          repo: cleanRepo,
        });

        if (reviewsRes.ok) {
          if (reviewsRes.truncated) diagnostics.truncated.reviews = true;
          pr.review = summarizeReviews(reviewsRes.items, { partialError: false });
        } else {
          recordFailure('reviews', reviewsRes.rateLimited, reviewsRes.errorMessage);
          pr.review = summarizeReviews(null, {
            partialError: true,
            errorReason: reviewsRes.errorMessage || 'Review API request failed.',
          });
        }

        // CI Check Runs + legacy Commit Statuses
        if (pr.headSha) {
          if (diagnostics.rateLimited) {
            pr.checks = summarizeChecks(null, null, {
              checkRunsFailed: true,
              statusesFailed: true,
            });
            return;
          }

          const encodedSha = encodeURIComponent(pr.headSha);
          const [crResult, stReq] = await Promise.all([
            fetchPaginatedGithubItems({
              initialUrl: `https://api.github.com/repos/${cleanRepo}/commits/${encodedSha}/check-runs?per_page=${GITHUB_PAGE_SIZE}`,
              extractItems: (data) => (Array.isArray(data?.check_runs) ? data.check_runs : []),
              maxPages: maxCheckRunPages,
              perPage: GITHUB_PAGE_SIZE,
              headers,
              fetchImpl,
              timeoutMs,
              hasToken,
              repo: cleanRepo,
            }),
            executeGithubRequest(
              `https://api.github.com/repos/${cleanRepo}/commits/${encodedSha}/status?per_page=${GITHUB_PAGE_SIZE}`,
              { headers, fetchImpl, timeoutMs }
            ),
          ]);

          let checkRunsData = null;
          let checkRunsFailed = false;
          if (crResult.ok) {
            if (crResult.truncated) diagnostics.truncated.checkRuns = true;
            checkRunsData = { check_runs: crResult.items };
          } else {
            checkRunsFailed = true;
            recordFailure('checkRuns', crResult.rateLimited, crResult.errorMessage);
          }

          let statusData = null;
          let statusesFailed = false;
          if (!stReq.ok) {
            statusesFailed = true;
            recordFailure('statuses', false, stReq.timedOut ? 'GitHub request timed out.' : 'GitHub request failed.');
          } else if (!stReq.response.ok) {
            statusesFailed = true;
            const stErr = await explainGithubHttpError(stReq.response, hasToken, cleanRepo);
            recordFailure('statuses', stErr.rateLimited, stErr.message);
          } else {
            try {
              const parsed = await stReq.response.json();
              statusData = parsed;
              const arr = Array.isArray(parsed?.statuses) ? parsed.statuses : [];
              if ((Number(parsed?.total_count) > arr.length) || arr.length >= GITHUB_PAGE_SIZE) {
                diagnostics.truncated.statuses = true;
              }
            } catch {
              statusesFailed = true;
              recordFailure('statuses', false, 'GitHub returned an invalid JSON response.');
            }
          }

          pr.checks = summarizeChecks(checkRunsData, statusData, {
            checkRunsFailed,
            statusesFailed,
          });
        }
      }
    );

    const status = token ? GITHUB_STATUS.CONNECTED : GITHUB_STATUS.PUBLIC_ONLY;
    const notes = [];
    if (diagnostics.rateLimited) {
      notes.push(
        diagnostics.rateLimitMessage || 'GitHub rate limit reached; results are partial.'
      );
    } else if (diagnostics.partialFailure) {
      notes.push(
        `${diagnostics.failedCalls} GitHub sub-request(s) failed; affected review/CI checks are marked unavailable.`
      );
    }
    const truncatedFlags = Object.entries(diagnostics.truncated)
      .filter(([, isTruncated]) => isTruncated)
      .map(([name]) => name);
    if (truncatedFlags.length > 0) {
      notes.push(`Scan truncated (${truncatedFlags.join(', ')}).`);
    }

    const baseMessage = token
      ? `Scanned ${basePrs.length} pull request(s) from ${cleanRepo}; ${finalMatch.matchedPrs.length} matched release issue keys.`
      : `Public mode (no GITHUB_TOKEN): scanned ${basePrs.length} PR(s) from ${cleanRepo}; ${finalMatch.matchedPrs.length} matched. Set GITHUB_TOKEN for private repos and higher rate limits.`;

    return {
      status,
      message: notes.length > 0 ? `${baseMessage} ${notes.join(' ')}` : baseMessage,
      repo: cleanRepo,
      pullRequests: finalMatch.matchedPrs,
      matchedByIssue: finalMatch.matchedByIssue,
      totalRepoPrsScanned: basePrs.length,
      diagnostics,
    };
  } catch {
    recordFailure('pulls', false, 'Unable to fetch GitHub data.');
    return {
      status: GITHUB_STATUS.ERROR,
      repo: cleanRepo,
      message: `Unable to fetch GitHub data for ${cleanRepo} due to an unexpected error.`,
      pullRequests: [],
      matchedByIssue: {},
      totalRepoPrsScanned: 0,
      diagnostics,
    };
  }
}
