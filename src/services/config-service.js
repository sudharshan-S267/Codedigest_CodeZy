/**
 * Tenant-scoped non-secret configuration storage via Forge KVS (`@forge/kvs`).
 *
 * SECURITY MODEL:
 * - Only NON-SECRET settings (like which GitHub `owner/repo` maps to a Jira
 *   project) are stored in KVS.
 * - API keys and tokens (`GITHUB_TOKEN`, `GEMINI_API_KEY`) live exclusively in
 *   encrypted Forge environment variables (`forge variables set --encrypt`) and
 *   are NEVER stored in KVS or returned to the frontend.
 * - Forge KVS automatically isolates data per app installation (tenant).
 */

import { kvs } from '@forge/kvs';
import { JIRA_PROJECT_KEY_REGEX, sanitizeGeminiModelName } from '../core/constants.js';

const GITHUB_OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function normalizeProjectKey(projectKey) {
  const cleanProject = String(projectKey || '').trim().toUpperCase();
  if (!JIRA_PROJECT_KEY_REGEX.test(cleanProject)) {
    return null;
  }
  return cleanProject;
}

function projectConfigKey(projectKey) {
  const cleanProject = normalizeProjectKey(projectKey);
  if (!cleanProject) {
    throw new Error('A valid Jira project key is required.');
  }
  return `repo-config:${cleanProject}`;
}

/**
 * Validate and normalize a GitHub repository slug ("owner/repo").
 * Accepts either "owner/repo" or "https://github.com/owner/repo".
 */
export function parseRepoSlug(input) {
  if (!input || typeof input !== 'string') {
    return null;
  }
  let trimmed = input.trim();
  if (!trimmed) return null;

  // Strip full GitHub URL prefix if the user pasted a browser URL
  const urlMatch = trimmed.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?\/?$/i);
  if (urlMatch) {
    trimmed = `${urlMatch[1]}/${urlMatch[2]}`;
  }

  // Strip trailing .git if supplied
  trimmed = trimmed.replace(/\.git$/i, '');

  const parts = trimmed.split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!GITHUB_OWNER_REGEX.test(owner) || !GITHUB_REPO_REGEX.test(repo)) return null;
  if (repo === '.' || repo === '..') return null;

  return `${owner}/${repo}`;
}

/**
 * Parse the comma-separated `GITHUB_ALLOWED_OWNERS` backend allowlist.
 * Invalid entries are discarded so misconfiguration never widens access.
 */
export function getAllowedGithubOwners(env = process.env) {
  const raw = String(env?.GITHUB_ALLOWED_OWNERS || '').trim();
  if (!raw) return [];
  const owners = new Set();
  for (const part of raw.split(',')) {
    const candidate = part.trim();
    if (GITHUB_OWNER_REGEX.test(candidate)) {
      owners.add(candidate.toLowerCase());
    }
  }
  return Array.from(owners);
}

/**
 * Enforce the owner allowlist for GitHub repositories.
 *
 * FAIL-SAFE RULE:
 * - If a shared backend `GITHUB_TOKEN` is configured, `GITHUB_ALLOWED_OWNERS`
 *   MUST also be configured with at least one valid owner. Otherwise requests
 *   fail closed so the shared token cannot access arbitrary private repos.
 * - If `GITHUB_ALLOWED_OWNERS` is configured (with or without a token), only
 *   repositories owned by an allowlisted owner/org are permitted.
 * - If neither `GITHUB_TOKEN` nor `GITHUB_ALLOWED_OWNERS` is set, only
 *   unauthenticated public-only requests are permitted.
 */
export function checkGithubOwnerAllowlist(repoInput, env = process.env) {
  const normalizedRepo = parseRepoSlug(repoInput);
  if (!normalizedRepo) {
    return {
      allowed: false,
      code: 'INVALID_REPO',
      reason: 'Invalid GitHub repository format. Use "owner/repo" (e.g., "octocat/hello-world").',
    };
  }

  const owner = normalizedRepo.split('/')[0].toLowerCase();
  const hasToken = Boolean(String(env?.GITHUB_TOKEN || '').trim());
  const allowedOwners = getAllowedGithubOwners(env);

  if (hasToken && allowedOwners.length === 0) {
    return {
      allowed: false,
      code: 'ALLOWLIST_MISSING',
      reason:
        'Shared GITHUB_TOKEN requires GITHUB_ALLOWED_OWNERS to be configured on the backend before accessing GitHub repositories.',
    };
  }

  if (allowedOwners.length > 0 && !allowedOwners.includes(owner)) {
    return {
      allowed: false,
      code: 'FORBIDDEN_OWNER',
      reason:
        'This GitHub repository owner is not permitted by the backend GITHUB_ALLOWED_OWNERS allowlist.',
    };
  }

  return {
    allowed: true,
    repo: normalizedRepo,
    mode: hasToken ? 'token' : 'public_only',
  };
}

export async function getProjectRepoConfig(projectKey) {
  if (!projectKey) return null;
  try {
    const value = await kvs.get(projectConfigKey(projectKey));
    if (!value || !value.repo) return null;
    return value;
  } catch (err) {
    console.warn('KVS read failed for project config:', err?.code || 'KVS_READ_ERROR');
    return null;
  }
}

export async function setProjectRepoConfig(
  projectKey,
  repoInput,
  updatedByAccountId = null,
  env = process.env
) {
  const cleanProject = normalizeProjectKey(projectKey);
  if (!cleanProject) {
    throw new Error('A valid Jira project key is required.');
  }

  // Empty string clears the mapping cleanly
  if (repoInput === null || repoInput === undefined || String(repoInput).trim() === '') {
    await kvs.delete(projectConfigKey(cleanProject));
    return null;
  }

  const allowCheck = checkGithubOwnerAllowlist(repoInput, env);
  if (!allowCheck.allowed) {
    const err = new Error(allowCheck.reason);
    err.code = allowCheck.code;
    throw err;
  }

  const record = {
    projectKey: cleanProject,
    repo: allowCheck.repo,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedByAccountId || null,
  };

  await kvs.set(projectConfigKey(cleanProject), record);
  return record;
}

/**
 * Report which backend integrations are configured WITHOUT exposing secret values.
 */
export function getBackendIntegrationFlags(env = process.env) {
  const safeModel = sanitizeGeminiModelName(env?.GEMINI_MODEL);

  return {
    hasGithubToken: Boolean(env?.GITHUB_TOKEN && String(env.GITHUB_TOKEN).trim()),
    hasGithubOwnerAllowlist: getAllowedGithubOwners(env).length > 0,
    hasGeminiKey: Boolean(env?.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()),
    geminiModel: safeModel,
  };
}
