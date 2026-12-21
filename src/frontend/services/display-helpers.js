/**
 * Frontend-only display, formatting, and presentation helpers for CodeZy.
 *
 * STRICT DATA INTEGRITY:
 * - Zero scoring, threshold, coverage, or readiness recalculation happens here.
 * - Every metric displayed is read verbatim from backend analysis responses.
 * - Missing values remain "Not available" / "N/A" / "Unknown" — never defaulted to 0.
 * - Semantic colors keep Green strictly for Ready / verified / successful states.
 */

import {
  BUG_EXEMPTION_APPROVAL_LABELS,
  EVIDENCE_STATUS,
  GITHUB_STATUS,
  NON_CODE_LABELS,
  QA_SIGNOFF_LABELS,
  READINESS_LABELS,
} from '../../core/constants.js';

export function getReadinessAppearance(label) {
  if (label === READINESS_LABELS.READY) return 'success';
  if (label === READINESS_LABELS.NEEDS_ATTENTION) return 'moved';
  if (label === READINESS_LABELS.AT_RISK) return 'removed';
  return 'default';
}

export function getReadinessBannerAppearance(label) {
  if (label === READINESS_LABELS.READY) return 'success';
  if (label === READINESS_LABELS.NEEDS_ATTENTION) return 'warning';
  if (label === READINESS_LABELS.AT_RISK) return 'error';
  return 'information';
}

export function getEvidenceStatusAppearance(status) {
  if (status === EVIDENCE_STATUS.COMPLETE) return 'success';
  if (status === EVIDENCE_STATUS.PARTIAL) return 'moved';
  return 'default';
}

export function getEvidenceStatusLabel(status) {
  if (status === EVIDENCE_STATUS.COMPLETE) return 'Complete';
  if (status === EVIDENCE_STATUS.PARTIAL) return 'Partial';
  if (status === EVIDENCE_STATUS.INSUFFICIENT) return 'Insufficient';
  return 'Not available';
}

export function getSeverityAppearance(severity) {
  if (severity === 'critical') return 'removed';
  if (severity === 'high') return 'moved';
  if (severity === 'medium') return 'inprogress';
  return 'default';
}

export function getCertaintyAppearance(certainty) {
  if (certainty === 'confirmed') return 'removed';
  if (certainty === 'potential') return 'moved';
  return 'default';
}

export function getStatusAppearance(statusCategory) {
  const cat = String(statusCategory || '').toLowerCase();
  if (cat === 'done') return 'success';
  if (cat === 'indeterminate') return 'inprogress';
  return 'default';
}

export function getPriorityAppearance(priority) {
  const value = String(priority || '').toLowerCase();
  if (['highest', 'blocker', 'critical', 'p0', 'sev0', 'sev-0'].includes(value)) {
    return 'removed';
  }
  if (['high', 'p1', 'sev1', 'sev-1'].includes(value)) {
    return 'moved';
  }
  return 'default';
}

export function getMatchStrengthAppearance(strength) {
  if (strength === 'strong') return 'success';
  if (strength === 'medium') return 'moved';
  return 'default';
}

export function getMatchStrengthLabel(strength) {
  if (strength === 'strong') return 'Strong (Verified)';
  if (strength === 'medium') return 'Medium (Provisional)';
  if (strength === 'weak') return 'Weak (Unverified)';
  return 'Unverified';
}

export function isClosedUnmerged(pr) {
  return String(pr?.state || '').toLowerCase() === 'closed' && !pr?.mergedAt;
}

export function getPrStateAppearance(state, mergedAt = null) {
  const normalized = String(state || '').toLowerCase();
  if (normalized === 'merged' || Boolean(mergedAt)) return 'success';
  if (normalized === 'open') return 'inprogress';
  return 'default';
}

export function getPrStateLabel(pr) {
  if (!pr) return 'unknown';
  if (pr.draft) return 'draft';
  if (isClosedUnmerged(pr)) return 'closed (unmerged)';
  return String(pr.state || 'unknown').toLowerCase();
}

export function getReviewAppearance(status) {
  if (status === 'approved') return 'success';
  if (status === 'changes_requested') return 'removed';
  if (status === 'pending') return 'moved';
  return 'default';
}

export function getReviewLabel(review) {
  if (!review) return 'Unknown';
  if (review.partialError) return 'Unavailable (API error)';
  const status = String(review.status || 'unknown').toLowerCase();
  if (status === 'approved') return 'Approved';
  if (status === 'changes_requested') return 'Changes requested';
  if (status === 'pending') return 'Pending';
  return 'Unknown';
}

export function getCiAppearance(status, partialError = false) {
  if (status === 'failure') return 'removed';
  if (partialError) return 'default';
  if (status === 'success') return 'success';
  if (status === 'pending') return 'moved';
  return 'default';
}

export function getCiLabel(checks) {
  if (!checks) return 'Unknown';
  const status = String(checks.status || 'unknown').toLowerCase();
  if (status === 'failure') return 'Failed';
  if (checks.partialError) return 'Unavailable (API error)';
  if (status === 'success') return 'Passed';
  if (status === 'pending') return 'Pending';
  return 'Unknown';
}

export function getGithubBadgeAppearance(status) {
  if (status === GITHUB_STATUS.CONNECTED) return 'success';
  if (status === GITHUB_STATUS.PUBLIC_ONLY) return 'moved';
  if (status === GITHUB_STATUS.TOKEN_REQUIRED || status === GITHUB_STATUS.ERROR) {
    return 'removed';
  }
  return 'default';
}

export function getGithubShortLabel(status) {
  if (status === GITHUB_STATUS.CONNECTED) return 'Connected';
  if (status === GITHUB_STATUS.PUBLIC_ONLY) return 'Public mode';
  if (status === GITHUB_STATUS.TOKEN_REQUIRED) return 'Token needed';
  if (status === GITHUB_STATUS.ERROR) return 'Error';
  return 'Not connected';
}

export function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Not available';
  }
  return `${value}%`;
}

export function formatCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Not available';
  }
  return String(value);
}

export function getProgressRatio(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    return null;
  }
  if (percent <= 0) return 0;
  if (percent >= 100) return 1;
  return percent / 100;
}

export function formatDateTime(isoString) {
  if (!isoString) return 'Not available';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return date.toLocaleString();
}

export function formatVersionLabel(version) {
  if (!version) return 'Unknown release';
  const statusTag =
    version.status === 'archived'
      ? 'Archived'
      : version.status === 'released'
        ? 'Released'
        : 'Unreleased';
  const dateSuffix = version.releaseDate ? ` · Due ${version.releaseDate}` : '';
  return `${version.name} (${statusTag}${dateSuffix})`;
}

// Display-only catalog describing backend `evidenceGaps` codes with source & actionable guidance.
const EVIDENCE_GAP_METADATA = {
  NO_RELEASE_ISSUES: {
    category: 'Jira Release',
    evidenceSource: 'Jira',
    state: 'Missing',
    stateAppearance: 'default',
    unknownRuleIds: [],
    recommendedAction:
      'Assign Jira issues to this release version (fixVersion) before evaluating release readiness.',
  },
  GITHUB_UNAVAILABLE: {
    category: 'GitHub Integration',
    evidenceSource: 'Integrations',
    state: 'Unavailable',
    stateAppearance: 'default',
    unknownRuleIds: ['UNKNOWN_GITHUB_UNAVAILABLE'],
    recommendedAction:
      'Map a GitHub repository in the Integrations tab (or mark non-code Jira issues with an explicit non-code label).',
  },
  GITHUB_RATE_LIMITED: {
    category: 'GitHub API Reliability',
    evidenceSource: 'GitHub API',
    state: 'Unavailable',
    stateAppearance: 'moved',
    unknownRuleIds: [],
    recommendedAction:
      'GitHub rate limits prevented full verification (not a code failure). Wait for limits to reset or configure GITHUB_TOKEN, then re-analyze.',
  },
  GITHUB_PARTIAL_FAILURE: {
    category: 'GitHub API Reliability',
    evidenceSource: 'GitHub API',
    state: 'Partial',
    stateAppearance: 'moved',
    unknownRuleIds: [],
    recommendedAction:
      'One or more GitHub API calls failed (not proof of failure). Re-run analysis once GitHub API availability stabilizes.',
  },
  GITHUB_PRS_TRUNCATED: {
    category: 'GitHub Scan Coverage',
    evidenceSource: 'GitHub',
    state: 'Partial',
    stateAppearance: 'moved',
    unknownRuleIds: [],
    recommendedAction:
      'PR scan hit pagination caps; verify recent release PRs in GitHub directly or ensure active PRs include exact Jira keys.',
  },
  GITHUB_ENRICHMENT_TRUNCATED: {
    category: 'GitHub Enrichment',
    evidenceSource: 'GitHub',
    state: 'Partial',
    stateAppearance: 'moved',
    unknownRuleIds: [],
    recommendedAction:
      'Review/CI enrichment hit per-release limits; inspect skipped PRs in GitHub directly to confirm checks and approvals.',
  },
  UNKNOWN_CI_STATUS: {
    category: 'CI Evidence',
    evidenceSource: 'GitHub CI',
    state: 'Unverified',
    stateAppearance: 'default',
    unknownRuleIds: ['UNKNOWN_CI_STATUS'],
    recommendedAction:
      'Confirm GitHub Actions / CI checks ran on the verified PR head commit (or retry if a GitHub check-run API call failed).',
  },
  REVIEW_PARTIAL_ERROR: {
    category: 'Code Review',
    evidenceSource: 'GitHub Reviews',
    state: 'Unavailable',
    stateAppearance: 'moved',
    unknownRuleIds: ['UNKNOWN_REVIEW_STATUS'],
    recommendedAction:
      'GitHub review status could not be loaded for one or more verified PRs; verify approvals in GitHub or re-run analysis.',
  },
  PROVISIONAL_PR_MATCHES: {
    category: 'PR Linking',
    evidenceSource: 'GitHub',
    state: 'Unverified',
    stateAppearance: 'moved',
    unknownRuleIds: ['UNKNOWN_NO_LINKED_PR'],
    recommendedAction:
      'Review provisional (medium-strength) PRs in the Dev Evidence tab and include the exact uppercase Jira key in the PR title or branch.',
  },
  INSUFFICIENT_CODE_PR_COVERAGE: {
    category: 'Code PR Coverage',
    evidenceSource: 'Jira + GitHub',
    state: 'Missing',
    stateAppearance: 'default',
    unknownRuleIds: ['UNKNOWN_NO_LINKED_PR', 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED'],
    recommendedAction:
      'Link a PR with the exact Jira key in its branch/title, or add an explicit non-code label (Bugs also require an approval label).',
  },
  INSUFFICIENT_TEST_EVIDENCE: {
    category: 'Test / QA Evidence',
    evidenceSource: 'Jira / CI',
    state: 'Missing',
    stateAppearance: 'default',
    unknownRuleIds: ['UNKNOWN_MISSING_TEST_EVIDENCE'],
    recommendedAction:
      'Ensure verified PRs report passing test CI checks (e.g. unit/e2e) or apply a QA sign-off label (such as "qa-passed") in Jira.',
  },
  NON_CODE_SIGNOFF_MISSING: {
    category: 'Non-Code Sign-Off',
    evidenceSource: 'Jira',
    state: 'Missing',
    stateAppearance: 'default',
    unknownRuleIds: [],
    recommendedAction:
      'Add an explicit QA or stakeholder sign-off label (e.g. "qa-passed", "qa-approved", or "stakeholder-approved") to a completed issue.',
  },
};

function collectRelatedIssueKeysForGap(gapCode, meta, analysis) {
  const keys = new Set();
  const unknowns = Array.isArray(analysis?.unknowns) ? analysis.unknowns : [];

  if (gapCode === 'NON_CODE_SIGNOFF_MISSING') {
    for (const key of analysis?.scoring?.exemptedIssueKeys || []) {
      keys.add(key);
    }
    return Array.from(keys);
  }

  const ruleIds = meta?.unknownRuleIds || [];
  if (ruleIds.length === 0) return [];

  for (const item of unknowns) {
    if (!ruleIds.includes(item?.ruleId)) continue;
    if (item?.relatedItem?.type === 'jira_issue' && item?.relatedItem?.key) {
      keys.add(item.relatedItem.key);
    }
  }
  return Array.from(keys);
}

/**
 * Prevent an older asynchronous analysis response from replacing a newer
 * selection or overwriting results after the panel has unmounted.
 */
export function isCurrentAnalysisResponse({ mounted, responseSeq, latestSeq }) {
  return Boolean(mounted) &&
    Number.isInteger(responseSeq) &&
    Number.isInteger(latestSeq) &&
    responseSeq === latestSeq;
}

/**
 * Resolve an issue key to its already-normalized Jira URL from the dashboard's
 * existing `issues` array. Never constructs or guesses URLs when absent.
 */
export function resolveIssueUrlByKey(issueKey, issues = []) {
  if (!issueKey || typeof issueKey !== 'string' || !Array.isArray(issues)) {
    return null;
  }
  const target = issueKey.trim().toUpperCase();
  if (!target) return null;

  for (const issue of issues) {
    if (String(issue?.key || '').trim().toUpperCase() === target) {
      return typeof issue.url === 'string' && issue.url.trim() ? issue.url.trim() : null;
    }
  }
  return null;
}

/**
 * Enrich backend `evidenceGaps` with display-only category, source, state badge,
 * matching Jira issue keys already present on backend `unknowns`, and next action.
 */
export function describeEvidenceGap(gap, analysis) {
  const code = String(gap?.code || 'UNKNOWN_GAP');
  const meta = EVIDENCE_GAP_METADATA[code] || {
    category: 'Release Evidence',
    evidenceSource: 'Release',
    state: 'Unverified',
    stateAppearance: 'default',
    unknownRuleIds: [],
    recommendedAction:
      'Review missing or unverified release evidence in Jira and connected integrations, then re-run analysis.',
  };

  let recommendedAction = meta.recommendedAction;
  if (
    code === 'INSUFFICIENT_CODE_PR_COVERAGE' &&
    Array.isArray(analysis?.unknowns) &&
    analysis.unknowns.some((u) => u?.ruleId === 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED')
  ) {
    recommendedAction =
      'Link a verified fix PR for the unapproved Bug(s), or add an explicit approval label ("qa-approved", "stakeholder-approved", or "exemption-approved").';
  }

  return {
    code,
    category: meta.category,
    evidenceSource: meta.evidenceSource,
    state: meta.state,
    stateAppearance: meta.stateAppearance,
    message: typeof gap?.message === 'string' && gap.message.trim()
      ? gap.message.trim()
      : 'Required evidence is incomplete or could not be verified.',
    recommendedAction,
    relatedIssueKeys: collectRelatedIssueKeysForGap(code, meta, analysis),
  };
}

/**
 * Derive a display-only GitHub API reliability summary strictly from fields
 * returned to the frontend (`devActivity` and `scoring.evidenceGaps`).
 * Never fabricates raw endpoint failure counts not forwarded by analysis-service.
 */
export function summarizeGithubReliability(analysis) {
  const dev = analysis?.devActivity;
  const gapCodes = new Set(
    Array.isArray(analysis?.scoring?.evidenceGaps)
      ? analysis.scoring.evidenceGaps.map((g) => g?.code).filter(Boolean)
      : []
  );

  if (!dev?.available) {
    return {
      label: getGithubShortLabel(dev?.status),
      appearance: getGithubBadgeAppearance(dev?.status),
      summary: 'GitHub is not connected; PR, review, and CI reliability cannot be verified.',
      flags: ['Not connected'],
      isHealthy: false,
    };
  }

  const flags = [];
  if (gapCodes.has('GITHUB_RATE_LIMITED')) flags.push('Rate limit reached');
  if (gapCodes.has('GITHUB_PARTIAL_FAILURE')) flags.push('Partial API failure');
  if (gapCodes.has('GITHUB_PRS_TRUNCATED')) flags.push('PR scan truncated');
  if (gapCodes.has('GITHUB_ENRICHMENT_TRUNCATED')) flags.push('Enrichment truncated');
  if (gapCodes.has('UNKNOWN_CI_STATUS')) {
    flags.push(`${dev.unknownChecks ?? 'Some'} PR(s) with unavailable/missing CI`);
  }
  if (gapCodes.has('REVIEW_PARTIAL_ERROR')) flags.push('Review API error');

  if (flags.length > 0) {
    return {
      label: 'Partial / Limited',
      appearance: 'moved',
      summary: `GitHub returned usable data, but verification was affected by: ${flags.join(', ')}.`,
      flags,
      isHealthy: false,
    };
  }

  return {
    label: 'Complete scan',
    appearance: 'success',
    summary: `Scanned ${formatCount(dev.totalRepoPrsScanned)} pull request(s) with no reported API failures or truncation flags.`,
    flags: [],
    isHealthy: true,
  };
}

function getPrStrengthRank(strength) {
  if (strength === 'strong') return 2;
  if (strength === 'medium') return 1;
  return 0;
}

/**
 * Determine a PR's highest backend-assigned match strength for display grouping.
 * Mirrors backend matchMetadata verbatim without re-running matching logic.
 */
export function getPrDisplayStrength(pr) {
  const keys = Array.isArray(pr?.linkedIssueKeys) && pr.linkedIssueKeys.length > 0
    ? pr.linkedIssueKeys
    : Object.keys(pr?.matchStrength || pr?.matchDetails || pr?.matchSources || {});

  let best = null;
  for (const key of keys) {
    const candidate =
      pr?.matchDetails?.[key]?.strength ||
      pr?.matchStrength?.[key] ||
      null;
    if (candidate === 'strong' || candidate === 'medium' || candidate === 'weak') {
      if (!best || getPrStrengthRank(candidate) > getPrStrengthRank(best)) {
        best = candidate;
      }
    }
  }

  if (best) return best;
  return null;
}

/**
 * Partition backend PR arrays into distinct display sections so weak, medium,
 * and closed-unmerged PRs never appear visually equivalent to strong evidence.
 */
export function partitionPullRequestsForDisplay(githubPullRequests = [], unverifiedPrEvidence = []) {
  const safePrs = Array.isArray(githubPullRequests) ? githubPullRequests : [];
  const safeUnverified = Array.isArray(unverifiedPrEvidence) ? unverifiedPrEvidence : [];

  const verifiedPrs = [];
  const provisionalPrs = [];
  const weakPrs = [];
  const closedUnmergedPrs = [];

  for (const pr of safePrs) {
    if (!pr) continue;
    if (isClosedUnmerged(pr)) {
      closedUnmergedPrs.push(pr);
      continue;
    }
    const strength = getPrDisplayStrength(pr);
    if (strength === 'strong') {
      verifiedPrs.push(pr);
    } else if (strength === 'medium') {
      provisionalPrs.push(pr);
    } else {
      weakPrs.push(pr);
    }
  }

  const unverifiedObservedFailures = safeUnverified.filter(
    (entry) => entry && entry.hasObservedFailure === true
  );

  return {
    verifiedPrs,
    provisionalPrs,
    weakPrs,
    closedUnmergedPrs,
    unverifiedObservedFailures,
  };
}

/**
 * Return all readable match source labels for a specific PR/issue association.
 */
export function getPrIssueMatchMeta(pr, issueKey) {
  const detail = pr?.matchDetails?.[issueKey] || null;
  const strength = detail?.strength || pr?.matchStrength?.[issueKey] || null;
  const sources = Array.isArray(detail?.sources) && detail.sources.length > 0
    ? detail.sources
    : pr?.matchSources?.[issueKey]
      ? [pr.matchSources[issueKey]]
      : [];

  return {
    strength,
    sources,
    primarySource: detail?.primarySource || pr?.matchSources?.[issueKey] || 'match',
    isFork: Boolean(detail?.isFork ?? pr?.isFork),
    authorAssociation: detail?.authorAssociation || pr?.authorAssociation || null,
    negated: Boolean(detail?.negated),
  };
}

/**
 * Build display rows strictly for issues listed in backend `scoring.exemptedIssueKeys`.
 * Never calculates exemptions on the frontend.
 */
export function buildExemptionRows(analysis, issues = []) {
  const keys = Array.isArray(analysis?.scoring?.exemptedIssueKeys)
    ? analysis.scoring.exemptedIssueKeys
    : [];
  if (keys.length === 0) return [];

  const issueMap = new Map();
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (issue?.key) issueMap.set(issue.key, issue);
  }

  return keys.map((key) => {
    const issue = issueMap.get(key) || null;
    const rawLabels = Array.isArray(issue?.labels) ? issue.labels : [];
    const normalized = rawLabels.map((l) => String(l || '').trim().toLowerCase());
    const exemptionLabels = rawLabels.filter((_, idx) => NON_CODE_LABELS.has(normalized[idx]));
    const signoffLabels = rawLabels.filter((_, idx) => QA_SIGNOFF_LABELS.has(normalized[idx]));
    const hasBugApproval = normalized.some((l) => BUG_EXEMPTION_APPROVAL_LABELS.has(l));
    const isBug = /\bbug\b/i.test(String(issue?.issueType || ''));

    return {
      key,
      url: issue?.url || null,
      issueType: issue?.issueType || 'Not available',
      status: issue?.status || 'Not available',
      statusCategory: issue?.statusCategory || '',
      exemptionLabels,
      signoffLabels,
      hasSignoff: signoffLabels.length > 0,
      isBug,
      hasBugApproval,
    };
  });
}

/**
 * Inspect whether a single issue carries non-code or QA sign-off labels for
 * display in the Jira Issue Panel (does not override backend exemption logic).
 */
export function getIssueLabelFlags(issue) {
  const rawLabels = Array.isArray(issue?.labels) ? issue.labels : [];
  const normalized = rawLabels.map((l) => String(l || '').trim().toLowerCase());
  return {
    exemptionLabels: rawLabels.filter((_, idx) => NON_CODE_LABELS.has(normalized[idx])),
    signoffLabels: rawLabels.filter((_, idx) => QA_SIGNOFF_LABELS.has(normalized[idx])),
    approvalLabels: rawLabels.filter((_, idx) => BUG_EXEMPTION_APPROVAL_LABELS.has(normalized[idx])),
  };
}
