/**
 * Shared constants for CodeZy — AI Release Sentinel.
 *
 * Keeping scoring weights, labels, API safety limits, and keyword lists in one
 * file guarantees that the deterministic risk engine, report builder, issue
 * panel, Rovo actions, and UI all use the exact same rules.
 */

export const SCORING = {
  BASE_SCORE: 100,

  // Confirmed risk penalties (backed by real observed Jira/GitHub facts)
  CRITICAL_ISSUE_PENALTY: 15,
  CRITICAL_ISSUE_CAP: 45,
  HIGH_ISSUE_PENALTY: 8,
  HIGH_ISSUE_CAP: 32,
  STANDARD_ISSUE_PENALTY: 3,
  STANDARD_ISSUE_CAP: 18,
  BLOCKED_DEPENDENCY_PENALTY: 10,
  BLOCKED_DEPENDENCY_CAP: 30,
  OVERDUE_ISSUE_PENALTY: 6,
  OVERDUE_ISSUE_CAP: 18,
  FAILED_CHECK_PENALTY: 15,
  FAILED_CHECK_CAP: 45,
  CHANGES_REQUESTED_PENALTY: 10,
  CHANGES_REQUESTED_CAP: 20,

  // Potential risk penalties (incomplete workflow signals)
  OPEN_PR_PENALTY: 6,
  OPEN_PR_CAP: 24,
  PENDING_REVIEW_PENALTY: 4,
  PENDING_REVIEW_CAP: 16,
  UNASSIGNED_ISSUE_PENALTY: 2,
  UNASSIGNED_ISSUE_CAP: 8,
  PAST_RELEASE_DATE_PENALTY: 10,

  // Hard cap applied when any confirmed critical blocker exists
  // Ensures a release with a critical blocker can never be labeled Ready/Needs Attention.
  CRITICAL_BLOCKER_MAX_SCORE: 59,

  // Thresholds for final readiness label
  READY_MIN_SCORE: 80,
  AT_RISK_BELOW_SCORE: 50,
};

export const READINESS_LABELS = {
  READY: 'Ready',
  NEEDS_ATTENTION: 'Needs Attention',
  AT_RISK: 'At Risk',
  INSUFFICIENT_EVIDENCE: 'Insufficient Evidence',
};

export const EVIDENCE_STATUS = {
  COMPLETE: 'complete',
  PARTIAL: 'partial',
  INSUFFICIENT: 'insufficient',
};

export const EVIDENCE_GATE = {
  READY_MIN_CODE_PR_COVERAGE: 80,
  READY_FULL_PR_COVERAGE_MAX_CODE_ISSUES: 3, // <= 3 code issues require 100% verified PR coverage
  READY_MIN_TEST_COVERAGE: 50,
};

// Explicit opt-in Jira labels for non-code issues exempted from PR coverage
export const NON_CODE_LABELS = new Set([
  'no-code',
  'docs-only',
  'non-code',
  'no-pr',
]);

// Explicit QA / stakeholder sign-off labels
export const QA_SIGNOFF_LABELS = new Set([
  'qa-passed',
  'qa-approved',
  'qa-verified',
  'tested',
  'stakeholder-approved',
  'exemption-approved',
]);

// Bugs require explicit approval/QA sign-off before any non-code exemption applies
export const BUG_EXEMPTION_APPROVAL_LABELS = new Set([
  'stakeholder-approved',
  'exemption-approved',
  'qa-approved',
]);

export const SEVERITIES = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  INFO: 'info',
};

export const CERTAINTY = {
  CONFIRMED: 'confirmed',
  POTENTIAL: 'potential',
  UNKNOWN: 'unknown',
};

export const GITHUB_STATUS = {
  CONNECTED: 'connected',
  PUBLIC_ONLY: 'public_only',
  NOT_CONFIGURED: 'not_configured',
  TOKEN_REQUIRED: 'token_required',
  ERROR: 'error',
};

export const API_LIMITS = {
  MAX_PROJECTS_PAGES: 10, // up to 500 projects
  MAX_VERSIONS_PAGES: 10, // up to 500 versions per project
  MAX_ISSUE_PAGES: 5, // up to 500 issues per release (100/page)
  MAX_GITHUB_PRS: 50, // keep API usage well within Forge timeouts & GitHub limits
  MAX_GITHUB_COMMITS_PER_PR: 20,
  MAX_GITHUB_CHECK_RUN_PRS: 15, // check-run & review lookups capped for latency/rate safety
  FETCH_TIMEOUT_MS: 12000,
  GEMINI_TIMEOUT_MS: 15000,
};

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

// Shared Jira project key format used across auth, config, and Rovo validation
export const JIRA_PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]*$/;

// Shared safe Gemini model-name validator (blocks path traversal and slashes)
const SAFE_GEMINI_MODEL_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function sanitizeGeminiModelName(rawModel) {
  const configured = String(rawModel || '').trim();
  if (
    configured &&
    !configured.includes('..') &&
    !configured.includes('/') &&
    !configured.includes('\\') &&
    SAFE_GEMINI_MODEL_REGEX.test(configured)
  ) {
    return configured;
  }
  return DEFAULT_GEMINI_MODEL;
}

// Jira priorities treated as critical release blockers
export const CRITICAL_PRIORITY_NAMES = new Set([
  'highest',
  'blocker',
  'critical',
  'p0',
  'sev0',
  'sev-0',
]);

// Jira priorities treated as high-priority release work
export const HIGH_PRIORITY_NAMES = new Set([
  'high',
  'p1',
  'sev1',
  'sev-1',
]);

// Patterns used to detect explicit test evidence in CI check names or Jira metadata
export const TEST_EVIDENCE_REGEX = /\b(test|tests|testing|unit|integration|e2e|cypress|playwright|jest|vitest|pytest|junit|spec|qa|verify|verification|check)\b/i;

// Fields requested from Jira enhanced JQL search (/rest/api/3/search/jql).
// Note: omitting `fields` on /search/jql returns only `id`, so we list them explicitly.
export const JIRA_RELEASE_ISSUE_FIELDS = [
  'summary',
  'status',
  'priority',
  'assignee',
  'issuetype',
  'duedate',
  'issuelinks',
  'fixVersions',
  'labels',
  'updated',
  'project',
];
