/**
 * Deterministic Release Risk Engine & Transparent Readiness Scoring.
 *
 * CORE PRINCIPLE:
 * - Zero AI guesses here. Every risk, deduction, coverage percentage, and label
 *   is computed purely from verified Jira and GitHub facts.
 * - Missing integrations or missing PR links are tracked honestly as "unknown"
 *   evidence with 0 penalty points — never treated as proof of failure.
 */

import {
  BUG_EXEMPTION_APPROVAL_LABELS,
  CERTAINTY,
  CRITICAL_PRIORITY_NAMES,
  EVIDENCE_GATE,
  EVIDENCE_STATUS,
  GITHUB_STATUS,
  HIGH_PRIORITY_NAMES,
  NON_CODE_LABELS,
  QA_SIGNOFF_LABELS,
  READINESS_LABELS,
  SCORING,
  SEVERITIES,
  TEST_EVIDENCE_REGEX,
} from './constants.js';

/**
 * Format an ISO date-only string ("YYYY-MM-DD") for safe comparison against today.
 */
function toIsoDate(value) {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function getPriorityBucket(priorityName) {
  const normalized = String(priorityName || '').trim().toLowerCase();
  if (CRITICAL_PRIORITY_NAMES.has(normalized)) return 'critical';
  if (HIGH_PRIORITY_NAMES.has(normalized)) return 'high';
  return 'standard';
}

function isGithubEvidenceAvailable(github) {
  if (!github) return false;
  return (
    github.status === GITHUB_STATUS.CONNECTED ||
    github.status === GITHUB_STATUS.PUBLIC_ONLY
  );
}

function makeRiskId(ruleId, itemKey) {
  return `${ruleId}:${itemKey || 'release'}`;
}

function addDeduction(breakdownMap, ruleId, label, certainty, points, cap) {
  if (!breakdownMap.has(ruleId)) {
    breakdownMap.set(ruleId, {
      ruleId,
      label,
      certainty,
      unitPenalty: points,
      cap: cap ?? null,
      count: 0,
      rawImpact: 0,
      appliedImpact: 0,
    });
  }
  const entry = breakdownMap.get(ruleId);
  entry.count += 1;
  entry.rawImpact += points;
  entry.appliedImpact = cap != null ? Math.min(entry.rawImpact, cap) : entry.rawImpact;
}

function isClosedUnmergedPr(pr) {
  return String(pr?.state || '').toLowerCase() === 'closed' && !pr?.mergedAt;
}

/**
 * Determine the M-5 match strength for a PR/issue association.
 * Prefers explicit `matchDetails` / `matchStrength` produced by Phase 4B.
 * For legacy/minimal PR objects lacking strength metadata, applies a
 * conservative fallback without silently promoting untrusted matches.
 */
function resolveMatchStrength(pr, issueKey) {
  const detailStrength = pr?.matchDetails?.[issueKey]?.strength;
  if (detailStrength === 'strong' || detailStrength === 'medium' || detailStrength === 'weak') {
    return detailStrength;
  }
  const directStrength = pr?.matchStrength?.[issueKey];
  if (directStrength === 'strong' || directStrength === 'medium' || directStrength === 'weak') {
    return directStrength;
  }
  if (isClosedUnmergedPr(pr) || pr?.isFork === true) {
    return 'weak';
  }
  const source = pr?.matchSources?.[issueKey];
  if (source === 'branch' || source === 'title') {
    return 'strong';
  }
  if (source === 'commit') {
    return 'medium';
  }
  return 'weak';
}

function strengthRank(strength) {
  if (strength === 'strong') return 2;
  if (strength === 'medium') return 1;
  return 0;
}

/**
 * Check whether a linked PR is eligible for verified coverage and PR/review/CI rules.
 */
function getPrLinkEligibility(pr, issueKey) {
  if (isClosedUnmergedPr(pr)) {
    return { eligible: false, strength: 'weak', reason: 'closed_unmerged' };
  }
  const strength = resolveMatchStrength(pr, issueKey);
  if (strength === 'strong') {
    return { eligible: true, strength: 'strong', reason: 'verified' };
  }
  if (strength === 'medium') {
    return { eligible: false, strength: 'medium', reason: 'provisional_match' };
  }
  return { eligible: false, strength: 'weak', reason: 'weak_match' };
}

function getNormalizedLabels(issue) {
  if (!Array.isArray(issue?.labels)) return [];
  return issue.labels
    .map((label) => String(label || '').trim().toLowerCase())
    .filter(Boolean);
}

function isBugIssue(issue) {
  return /\bbug\b/i.test(String(issue?.issueType || ''));
}

function hasExplicitQaSignoff(issue) {
  const labels = getNormalizedLabels(issue);
  return labels.some((label) => QA_SIGNOFF_LABELS.has(label));
}

/**
 * Evaluate whether a Jira issue carries a valid explicit non-code exemption.
 *
 * SECURITY / INTEGRITY RULE:
 * - Only explicit opt-in labels (`no-code`, `docs-only`, `non-code`, `no-pr`) qualify.
 * - Bugs are NEVER exempted solely by adding a non-code label; they require an
 *   explicit approval label (`stakeholder-approved`, `exemption-approved`, `qa-approved`).
 */
function evaluateNonCodeExemption(issue) {
  const labels = getNormalizedLabels(issue);
  const hasNonCodeLabel = labels.some((label) => NON_CODE_LABELS.has(label));
  if (!hasNonCodeLabel) {
    return { exempted: false, bugExemptionDenied: false };
  }

  if (isBugIssue(issue)) {
    const hasApproval = labels.some((label) => BUG_EXEMPTION_APPROVAL_LABELS.has(label));
    if (hasApproval) {
      return { exempted: true, bugExemptionDenied: false, reason: 'bug_with_explicit_approval' };
    }
    return { exempted: false, bugExemptionDenied: true, reason: 'bug_requires_approval' };
  }

  return { exempted: true, bugExemptionDenied: false, reason: 'non_code_label' };
}

/**
 * Detect whether a Jira issue carries explicit test/QA metadata (labels or type).
 */
function issueHasTestSignal(issue) {
  if (TEST_EVIDENCE_REGEX.test(issue.issueType || '')) return true;
  if (TEST_EVIDENCE_REGEX.test(issue.summary || '')) return true;
  if (Array.isArray(issue.labels)) {
    return issue.labels.some((label) => TEST_EVIDENCE_REGEX.test(label));
  }
  return false;
}

/**
 * Analyze a Jira release + optional GitHub evidence deterministically.
 *
 * @param {object} input
 * @param {object|null} input.project - Normalized Jira project
 * @param {object|null} input.version - Normalized Jira release/version
 * @param {Array<object>} input.issues - Normalized Jira issues in this release
 * @param {object|null} input.github - GitHub evidence result { status, message, repo, pullRequests, matchedByIssue }
 * @param {string|Date} [input.now] - Injectable clock for deterministic testing
 */
export function analyzeRelease({
  project = null,
  version = null,
  issues = [],
  github = null,
  now = new Date(),
}) {
  const safeIssues = Array.isArray(issues) ? issues : [];
  const todayIso = toIsoDate(now);
  const githubAvailable = isGithubEvidenceAvailable(github);
  const matchedByIssue = github?.matchedByIssue || {};
  const pullRequests = Array.isArray(github?.pullRequests) ? github.pullRequests : [];

  const risks = [];
  const unknowns = [];
  const breakdownMap = new Map();

  let unresolvedIssues = 0;
  let resolvedIssues = 0;
  let unresolvedCriticalCount = 0;
  let unresolvedHighCount = 0;
  let unresolvedStandardCount = 0;
  let blockedDependencyCount = 0;
  let overdueIssueCount = 0;
  let unassignedUnresolvedCount = 0;

  let issuesWithLinkedPr = 0;
  let issuesWithTestEvidence = 0;
  let releaseHasTestCheckRun = false;

  let codeIssuesCount = 0;
  let codeIssuesWithStrongPr = 0;
  let nonCodeIssuesCount = 0;
  let exemptedIssuesWithSignoff = 0;
  let strongPrReviewPartialErrorCount = 0;
  const exemptedIssueKeys = [];

  // Inspect PR-level stats strictly from matched (verified) release PRs
  const seenPrNumbers = new Set();
  const devActivity = {
    available: githubAvailable,
    status: github?.status || GITHUB_STATUS.NOT_CONFIGURED,
    message: github?.message || 'GitHub is not connected for this project.',
    repo: github?.repo || null,
    totalRepoPrsScanned: github?.totalRepoPrsScanned || 0,
    matchedPrCount: 0,
    openPrs: 0,
    mergedPrs: 0,
    closedUnmergedPrs: 0,
    provisionalPrCount: 0,
    weakPrCount: 0,
    pendingReviews: 0,
    changesRequestedPrs: 0,
    approvedPrs: 0,
    failedChecks: 0,
    passedChecks: 0,
    pendingChecks: 0,
    unknownChecks: 0,
  };

  // Track GitHub integration availability honestly (0 penalty points!)
  if (!githubAvailable) {
    unknowns.push({
      id: makeRiskId('UNKNOWN_GITHUB_UNAVAILABLE', project?.key || 'project'),
      ruleId: 'UNKNOWN_GITHUB_UNAVAILABLE',
      severity: SEVERITIES.INFO,
      certainty: CERTAINTY.UNKNOWN,
      title: 'GitHub development evidence unavailable',
      explanation:
        github?.message ||
        'No GitHub repository is connected for this project. Pull requests, code reviews, and CI checks cannot be verified.',
      evidence: [
        `GitHub integration status: ${devActivity.status}`,
      ],
      relatedItem: project
        ? { type: 'project', key: project.key, label: project.name, url: null }
        : null,
      recommendedAction:
        'Connect a GitHub repository in the Integrations tab (and set GITHUB_TOKEN on the backend for private repos or higher rate limits).',
      scoreImpact: 0,
    });
  }

  // Evaluate release target date rule
  if (
    version &&
    !version.released &&
    version.releaseDate &&
    todayIso &&
    version.releaseDate < todayIso
  ) {
    const hasUnresolved = safeIssues.some((issue) => !issue.isResolved);
    if (hasUnresolved) {
      addDeduction(
        breakdownMap,
        'PAST_RELEASE_DATE',
        'Target release date passed with unresolved issues',
        CERTAINTY.POTENTIAL,
        SCORING.PAST_RELEASE_DATE_PENALTY,
        SCORING.PAST_RELEASE_DATE_PENALTY
      );
      risks.push({
        id: makeRiskId('PAST_RELEASE_DATE', version.id || version.name),
        ruleId: 'PAST_RELEASE_DATE',
        severity: SEVERITIES.MEDIUM,
        certainty: CERTAINTY.POTENTIAL,
        title: `Release target date passed (${version.releaseDate})`,
        explanation: `This release is still marked "${version.status}" even though its target release date (${version.releaseDate}) is before today (${todayIso}), and unresolved issues remain.`,
        evidence: [
          `Release date: ${version.releaseDate}`,
          `Evaluation date: ${todayIso}`,
          `Release status: ${version.status}`,
        ],
        relatedItem: {
          type: 'release',
          key: version.name,
          label: version.name,
          url: null,
        },
        recommendedAction:
          'Confirm whether remaining issues should be moved to a future version or update the target release date.',
        scoreImpact: -SCORING.PAST_RELEASE_DATE_PENALTY,
      });
    }
  }

  // Track unique PRs linked to issues in this release so each PR is scored once.
  // Only `strong` + open/merged matches enter `verifiedPrMap` (coverage & scoring).
  // Medium, weak, and closed-unmerged PRs stay in `unverifiedPrMap` for transparency.
  const verifiedPrMap = new Map();
  const unverifiedPrMap = new Map();
  const unverifiedPrEvidence = [];

  for (const issue of safeIssues) {
    const linkedPrs = githubAvailable && Array.isArray(matchedByIssue[issue.key])
      ? matchedByIssue[issue.key]
      : [];

    const verifiedIssuePrs = [];
    const nonVerifiedIssuePrs = [];

    for (const pr of linkedPrs) {
      const eligibility = getPrLinkEligibility(pr, issue.key);
      if (eligibility.eligible) {
        verifiedIssuePrs.push(pr);
        if (!verifiedPrMap.has(pr.number)) {
          verifiedPrMap.set(pr.number, { pr, issueKeys: new Set([issue.key]) });
        } else {
          verifiedPrMap.get(pr.number).issueKeys.add(issue.key);
        }
      } else {
        nonVerifiedIssuePrs.push({ pr, ...eligibility });
        if (!unverifiedPrMap.has(pr.number)) {
          unverifiedPrMap.set(pr.number, {
            pr,
            issueKeys: new Set([issue.key]),
            highestStrength: eligibility.strength,
            reasons: new Set([eligibility.reason]),
          });
        } else {
          const entry = unverifiedPrMap.get(pr.number);
          entry.issueKeys.add(issue.key);
          if (strengthRank(eligibility.strength) > strengthRank(entry.highestStrength)) {
            entry.highestStrength = eligibility.strength;
          }
          entry.reasons.add(eligibility.reason);
        }
      }
    }

    // Evaluate explicit non-code exemption rules (Bugs require explicit approval!)
    const exemption = evaluateNonCodeExemption(issue);
    if (exemption.exempted) {
      nonCodeIssuesCount += 1;
      exemptedIssueKeys.push(issue.key);
      if (hasExplicitQaSignoff(issue)) {
        exemptedIssuesWithSignoff += 1;
      }
    } else {
      codeIssuesCount += 1;
      if (verifiedIssuePrs.length > 0) {
        codeIssuesWithStrongPr += 1;
      }
      if (exemption.bugExemptionDenied) {
        unknowns.push({
          id: makeRiskId('UNKNOWN_BUG_EXEMPTION_UNAPPROVED', issue.key),
          ruleId: 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED',
          severity: SEVERITIES.INFO,
          certainty: CERTAINTY.UNKNOWN,
          title: `Non-code exemption not applied to Bug ${issue.key}`,
          explanation: `${issue.key} is a Bug carrying a non-code label without explicit approval ("stakeholder-approved", "exemption-approved", or "qa-approved"), so code-evidence requirements still apply.`,
          evidence: [
            `Issue type: ${issue.issueType}`,
            `Labels: ${getNormalizedLabels(issue).join(', ') || 'none'}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Link the verified fix PR, or add an explicit approval label after stakeholder/QA sign-off.',
          scoreImpact: 0,
        });
      }
    }

    // Only strong (verified) open/merged links contribute to coverage & test checks
    if (verifiedIssuePrs.length > 0) {
      issuesWithLinkedPr += 1;
    }

    const prHasTestCheck = verifiedIssuePrs.some(
      (pr) =>
        pr.checks?.partialError !== true &&
        Array.isArray(pr.checks?.testCheckNames) &&
        pr.checks.testCheckNames.length > 0
    );
    if (prHasTestCheck) {
      releaseHasTestCheckRun = true;
    }
    if (prHasTestCheck || issueHasTestSignal(issue) || hasExplicitQaSignoff(issue)) {
      issuesWithTestEvidence += 1;
    }

    if (issue.isResolved) {
      resolvedIssues += 1;
    } else {
      unresolvedIssues += 1;
      const bucket = getPriorityBucket(issue.priority);

      if (bucket === 'critical') {
        unresolvedCriticalCount += 1;
        addDeduction(
          breakdownMap,
          'UNRESOLVED_CRITICAL_ISSUE',
          'Unresolved critical/highest-priority issues',
          CERTAINTY.CONFIRMED,
          SCORING.CRITICAL_ISSUE_PENALTY,
          SCORING.CRITICAL_ISSUE_CAP
        );
        risks.push({
          id: makeRiskId('UNRESOLVED_CRITICAL_ISSUE', issue.key),
          ruleId: 'UNRESOLVED_CRITICAL_ISSUE',
          severity: SEVERITIES.CRITICAL,
          certainty: CERTAINTY.CONFIRMED,
          title: `Unresolved ${issue.priority} issue: ${issue.key}`,
          explanation: `${issue.key} ("${issue.summary}") is prioritized as ${issue.priority} and is still in "${issue.status}" status.`,
          evidence: [
            `Status: ${issue.status} (not Done)`,
            `Priority: ${issue.priority}`,
            `Assignee: ${issue.assignee || 'Unassigned'}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Resolve and verify this issue before shipping, or obtain explicit stakeholder sign-off to defer it to the next release.',
          scoreImpact: -SCORING.CRITICAL_ISSUE_PENALTY,
        });
      } else if (bucket === 'high') {
        unresolvedHighCount += 1;
        addDeduction(
          breakdownMap,
          'UNRESOLVED_HIGH_ISSUE',
          'Unresolved high-priority issues',
          CERTAINTY.CONFIRMED,
          SCORING.HIGH_ISSUE_PENALTY,
          SCORING.HIGH_ISSUE_CAP
        );
        risks.push({
          id: makeRiskId('UNRESOLVED_HIGH_ISSUE', issue.key),
          ruleId: 'UNRESOLVED_HIGH_ISSUE',
          severity: SEVERITIES.HIGH,
          certainty: CERTAINTY.CONFIRMED,
          title: `Unresolved ${issue.priority} issue: ${issue.key}`,
          explanation: `${issue.key} ("${issue.summary}") is marked ${issue.priority} priority and has not reached Done (current status: "${issue.status}").`,
          evidence: [
            `Status: ${issue.status}`,
            `Priority: ${issue.priority}`,
            `Assignee: ${issue.assignee || 'Unassigned'}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Prioritize completion or confirm whether this item can be safely moved out of the release.',
          scoreImpact: -SCORING.HIGH_ISSUE_PENALTY,
        });
      } else {
        unresolvedStandardCount += 1;
        addDeduction(
          breakdownMap,
          'UNRESOLVED_STANDARD_ISSUE',
          'Unresolved standard/low-priority issues',
          CERTAINTY.CONFIRMED,
          SCORING.STANDARD_ISSUE_PENALTY,
          SCORING.STANDARD_ISSUE_CAP
        );
        risks.push({
          id: makeRiskId('UNRESOLVED_STANDARD_ISSUE', issue.key),
          ruleId: 'UNRESOLVED_STANDARD_ISSUE',
          severity: SEVERITIES.LOW,
          certainty: CERTAINTY.CONFIRMED,
          title: `Incomplete release issue: ${issue.key}`,
          explanation: `${issue.key} ("${issue.summary}") is still in "${issue.status}" status.`,
          evidence: [
            `Status: ${issue.status}`,
            `Priority: ${issue.priority}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Complete this issue before release or reschedule it to a later version.',
          scoreImpact: -SCORING.STANDARD_ISSUE_PENALTY,
        });
      }

      // Unassigned unresolved work
      if (!issue.assignee) {
        unassignedUnresolvedCount += 1;
        addDeduction(
          breakdownMap,
          'UNASSIGNED_UNRESOLVED_ISSUE',
          'Unresolved issues without an assignee',
          CERTAINTY.POTENTIAL,
          SCORING.UNASSIGNED_ISSUE_PENALTY,
          SCORING.UNASSIGNED_ISSUE_CAP
        );
        risks.push({
          id: makeRiskId('UNASSIGNED_UNRESOLVED_ISSUE', issue.key),
          ruleId: 'UNASSIGNED_UNRESOLVED_ISSUE',
          severity: SEVERITIES.LOW,
          certainty: CERTAINTY.POTENTIAL,
          title: `Unassigned open issue: ${issue.key}`,
          explanation: `${issue.key} is still unresolved ("${issue.status}") and has no owner assigned.`,
          evidence: ['Assignee: Unassigned', `Status: ${issue.status}`],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Assign an owner to drive completion or confirm whether this ticket belongs in the release.',
          scoreImpact: -SCORING.UNASSIGNED_ISSUE_PENALTY,
        });
      }

      // Overdue unresolved issue
      if (issue.dueDate && todayIso && issue.dueDate < todayIso) {
        overdueIssueCount += 1;
        addDeduction(
          breakdownMap,
          'OVERDUE_ISSUE',
          'Overdue unresolved issues',
          CERTAINTY.CONFIRMED,
          SCORING.OVERDUE_ISSUE_PENALTY,
          SCORING.OVERDUE_ISSUE_CAP
        );
        risks.push({
          id: makeRiskId('OVERDUE_ISSUE', issue.key),
          ruleId: 'OVERDUE_ISSUE',
          severity: SEVERITIES.MEDIUM,
          certainty: CERTAINTY.CONFIRMED,
          title: `Overdue issue: ${issue.key} (due ${issue.dueDate})`,
          explanation: `${issue.key} passed its Jira due date (${issue.dueDate}) while still in "${issue.status}" status.`,
          evidence: [
            `Due date: ${issue.dueDate}`,
            `Evaluation date: ${todayIso}`,
            `Status: ${issue.status}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: issue.key,
            label: `${issue.key}: ${issue.summary}`,
            url: issue.url,
          },
          recommendedAction:
            'Review blockers with the assignee and either expedite resolution or adjust scope/timeline.',
          scoreImpact: -SCORING.OVERDUE_ISSUE_PENALTY,
        });
      }
    }

    // Check unresolved "is blocked by" Jira dependencies regardless of current issue status
    const activeBlockers = (issue.dependencies?.blockedBy || []).filter(
      (dep) => !dep.isResolved
    );
    if (activeBlockers.length > 0) {
      blockedDependencyCount += activeBlockers.length;
      for (const blocker of activeBlockers) {
        addDeduction(
          breakdownMap,
          'BLOCKED_DEPENDENCY',
          'Issues blocked by unresolved dependencies',
          CERTAINTY.CONFIRMED,
          SCORING.BLOCKED_DEPENDENCY_PENALTY,
          SCORING.BLOCKED_DEPENDENCY_CAP
        );
        risks.push({
          id: makeRiskId('BLOCKED_DEPENDENCY', `${issue.key}<-${blocker.key}`),
          ruleId: 'BLOCKED_DEPENDENCY',
          severity: SEVERITIES.HIGH,
          certainty: CERTAINTY.CONFIRMED,
          title: `${issue.key} is blocked by unresolved ${blocker.key}`,
          explanation: `Jira link shows ${issue.key} "${blocker.relation}" ${blocker.key}, which is currently in "${blocker.status}" status (not Done).`,
          evidence: [
            `Blocked issue: ${issue.key} (${issue.status})`,
            `Blocking issue: ${blocker.key} (${blocker.status})`,
            `Link type: ${blocker.relation}`,
          ],
          relatedItem: {
            type: 'jira_issue',
            key: blocker.key,
            label: `${blocker.key}: ${blocker.summary || blocker.status}`,
            url: blocker.url || issue.url,
          },
          recommendedAction: `Resolve ${blocker.key} first or verify whether the dependency link is outdated.`,
          scoreImpact: -SCORING.BLOCKED_DEPENDENCY_PENALTY,
        });
      }
    }

    // Missing verified PR evidence is recorded as UNKNOWN (never a penalty!).
    // Medium, weak, and closed-unmerged matches must NOT suppress this warning.
    // Valid explicitly exempted non-code issues do not emit missing-PR warnings.
    if (githubAvailable && !exemption.exempted && verifiedIssuePrs.length === 0) {
      const hasProvisionalOrWeak = nonVerifiedIssuePrs.length > 0;
      const summaryNote = hasProvisionalOrWeak
        ? ` Found ${nonVerifiedIssuePrs.length} unverified/provisional or closed-unmerged PR association(s), which do not count as verified coverage or trigger PR/CI penalties.`
        : '';
      unknowns.push({
        id: makeRiskId('UNKNOWN_NO_LINKED_PR', issue.key),
        ruleId: 'UNKNOWN_NO_LINKED_PR',
        severity: SEVERITIES.INFO,
        certainty: CERTAINTY.UNKNOWN,
        title: hasProvisionalOrWeak
          ? `No verified pull request found for ${issue.key}`
          : `No linked pull request found for ${issue.key}`,
        explanation:
          `CodeZy scanned ${devActivity.totalRepoPrsScanned} pull request(s) in ${devActivity.repo || 'the connected repository'} and found no strongly verified PR link for "${issue.key}".${summaryNote}`,
        evidence: [
          `Repository: ${devActivity.repo || 'Unknown'}`,
          `PRs scanned: ${devActivity.totalRepoPrsScanned}`,
          `Issue status: ${issue.status}`,
          ...(hasProvisionalOrWeak
            ? [
                `Unverified PR(s): ${nonVerifiedIssuePrs
                  .map((item) => `#${item.pr.number} (${item.reason})`)
                  .join(', ')}`,
              ]
            : []),
        ],
        relatedItem: {
          type: 'jira_issue',
          key: issue.key,
          label: `${issue.key}: ${issue.summary}`,
          url: issue.url,
        },
        recommendedAction:
          `If code changes were made, include "${issue.key}" in the PR title or branch name, or confirm no code change is needed.`,
        scoreImpact: 0,
      });
    }
  }

  // Record unverified/provisional/closed-unmerged PRs transparently without scoring impact
  for (const { pr, issueKeys, highestStrength, reasons } of unverifiedPrMap.values()) {
    // Skip PRs that already qualified as verified for another issue in this release
    if (verifiedPrMap.has(pr.number)) continue;

    if (isClosedUnmergedPr(pr)) {
      devActivity.closedUnmergedPrs += 1;
    } else if (highestStrength === 'medium') {
      devActivity.provisionalPrCount += 1;
    } else {
      devActivity.weakPrCount += 1;
    }

    const hasObservedFailure =
      pr.checks?.status === 'failure' || pr.review?.status === 'changes_requested';

    const evidenceEntry = {
      number: pr.number,
      title: pr.title,
      state: pr.state,
      url: pr.url || null,
      issueKeys: Array.from(issueKeys),
      highestStrength,
      reasons: Array.from(reasons),
      reviewStatus: pr.review?.status || 'unknown',
      ciStatus: pr.checks?.status || 'unknown',
      hasObservedFailure,
      matchDetails: pr.matchDetails || null,
    };
    unverifiedPrEvidence.push(evidenceEntry);

    if (hasObservedFailure) {
      unknowns.push({
        id: makeRiskId('UNKNOWN_UNVERIFIED_PR_FAILURE', `PR-${pr.number}`),
        ruleId: 'UNKNOWN_UNVERIFIED_PR_FAILURE',
        severity: SEVERITIES.INFO,
        certainty: CERTAINTY.UNKNOWN,
        title: `Unverified PR #${pr.number} has reported review/CI failure`,
        explanation: `PR #${pr.number} ("${pr.title}") is associated via unverified evidence (${Array.from(reasons).join(', ')}) and reports review="${evidenceEntry.reviewStatus}" / CI="${evidenceEntry.ciStatus}". It did not penalize the score, but should be verified manually.`,
        evidence: [
          `PR state: ${pr.state}`,
          `Highest match strength: ${highestStrength}`,
          `Associated Jira key(s): ${Array.from(issueKeys).join(', ')}`,
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url || null,
        },
        recommendedAction:
          'Verify whether this PR actually belongs to the release before ignoring the reported review or CI failure.',
        scoreImpact: 0,
      });
    }
  }

  // Evaluate ONLY strongly verified open/merged Pull Requests (reviews, merge state, CI checks)
  for (const { pr, issueKeys } of verifiedPrMap.values()) {
    if (seenPrNumbers.has(pr.number)) continue;
    seenPrNumbers.add(pr.number);

    const linkedKeysList = Array.from(issueKeys).join(', ');
    devActivity.matchedPrCount += 1;

    if (pr.state === 'merged') {
      devActivity.mergedPrs += 1;
    } else if (pr.state === 'open') {
      devActivity.openPrs += 1;
      addDeduction(
        breakdownMap,
        'OPEN_LINKED_PR',
        'Open (unmerged) linked pull requests',
        CERTAINTY.POTENTIAL,
        SCORING.OPEN_PR_PENALTY,
        SCORING.OPEN_PR_CAP
      );
      risks.push({
        id: makeRiskId('OPEN_LINKED_PR', `PR-${pr.number}`),
        ruleId: 'OPEN_LINKED_PR',
        severity: SEVERITIES.MEDIUM,
        certainty: CERTAINTY.POTENTIAL,
        title: `Open pull request #${pr.number} is not merged`,
        explanation: `Pull request #${pr.number} ("${pr.title}") is linked to ${linkedKeysList} via ${pr.matchSources?.[linkedKeysList.split(', ')[0]] || 'verified key match'} and is still open.`,
        evidence: [
          `PR state: open${pr.draft ? ' (draft)' : ''}`,
          `Branch: ${pr.headRef || 'unknown'} → ${pr.baseRef || 'unknown'}`,
          `Linked Jira issue(s): ${linkedKeysList}`,
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction:
          'Complete code review, resolve checks, and merge this PR before cutting the release (or defer the linked issue).',
        scoreImpact: -SCORING.OPEN_PR_PENALTY,
      });
    } else {
      devActivity.closedUnmergedPrs += 1;
    }

    // Review status checks (distinguish API partial failure from 0 reviews)
    const reviewPartialError = pr.review?.partialError === true;
    if (reviewPartialError) {
      strongPrReviewPartialErrorCount += 1;
      unknowns.push({
        id: makeRiskId('UNKNOWN_REVIEW_STATUS', `PR-${pr.number}`),
        ruleId: 'UNKNOWN_REVIEW_STATUS',
        severity: SEVERITIES.INFO,
        certainty: CERTAINTY.UNKNOWN,
        title: `Review status unavailable for PR #${pr.number}`,
        explanation: `GitHub review data could not be retrieved for PR #${pr.number}. CodeZy cannot confirm review approval or requested changes.`,
        evidence: [
          `PR state: ${pr.state}`,
          `Linked Jira issue(s): ${linkedKeysList}`,
          'GitHub review partialError: true',
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction:
          'Check GitHub API availability or rate limits and retry the analysis.',
        scoreImpact: 0,
      });
    }
    const reviewStatus = reviewPartialError
      ? 'unknown'
      : pr.review?.status || 'unknown';
    if (reviewStatus === 'changes_requested') {
      devActivity.changesRequestedPrs += 1;
      addDeduction(
        breakdownMap,
        'PR_CHANGES_REQUESTED',
        'Linked PRs with requested changes',
        CERTAINTY.CONFIRMED,
        SCORING.CHANGES_REQUESTED_PENALTY,
        SCORING.CHANGES_REQUESTED_CAP
      );
      risks.push({
        id: makeRiskId('PR_CHANGES_REQUESTED', `PR-${pr.number}`),
        ruleId: 'PR_CHANGES_REQUESTED',
        severity: SEVERITIES.HIGH,
        certainty: CERTAINTY.CONFIRMED,
        title: `Changes requested on PR #${pr.number}`,
        explanation: `A reviewer requested changes on PR #${pr.number} ("${pr.title}"), linked to ${linkedKeysList}.`,
        evidence: [
          `Review state: CHANGES_REQUESTED`,
          `Linked Jira issue(s): ${linkedKeysList}`,
          `PR state: ${pr.state}`,
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction:
          'Address the requested review feedback and obtain re-approval before merging.',
        scoreImpact: -SCORING.CHANGES_REQUESTED_PENALTY,
      });
    } else if (reviewStatus === 'approved') {
      devActivity.approvedPrs += 1;
    } else if (reviewStatus === 'pending' && pr.state === 'open') {
      devActivity.pendingReviews += 1;
      addDeduction(
        breakdownMap,
        'PR_PENDING_REVIEW',
        'Open linked PRs awaiting code review approval',
        CERTAINTY.POTENTIAL,
        SCORING.PENDING_REVIEW_PENALTY,
        SCORING.PENDING_REVIEW_CAP
      );
      risks.push({
        id: makeRiskId('PR_PENDING_REVIEW', `PR-${pr.number}`),
        ruleId: 'PR_PENDING_REVIEW',
        severity: SEVERITIES.MEDIUM,
        certainty: CERTAINTY.POTENTIAL,
        title: `Pending code review on PR #${pr.number}`,
        explanation: `Open PR #${pr.number} ("${pr.title}") linked to ${linkedKeysList} has no approved review recorded yet.`,
        evidence: [
          `Review state: pending (${pr.review?.totalReviews || 0} review(s) submitted)`,
          `Linked Jira issue(s): ${linkedKeysList}`,
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction:
          'Request review from a teammate or code owner so the PR can be verified and merged.',
        scoreImpact: -SCORING.PENDING_REVIEW_PENALTY,
      });
    }

    // CI check status — preserve M-4 partial-failure honesty (never turn partialError into success)
    const rawCiState = pr.checks?.status || 'unknown';
    const ciPartialError = pr.checks?.partialError === true;
    const ciState = rawCiState === 'failure' ? 'failure' : ciPartialError ? 'unknown' : rawCiState;

    if (ciState === 'failure') {
      devActivity.failedChecks += 1;
      const failedNames = Array.isArray(pr.checks?.failedNames)
        ? pr.checks.failedNames
        : [];
      addDeduction(
        breakdownMap,
        'FAILED_CI_CHECK',
        'Failed CI checks on linked PRs',
        CERTAINTY.CONFIRMED,
        SCORING.FAILED_CHECK_PENALTY,
        SCORING.FAILED_CHECK_CAP
      );
      risks.push({
        id: makeRiskId('FAILED_CI_CHECK', `PR-${pr.number}`),
        ruleId: 'FAILED_CI_CHECK',
        severity: SEVERITIES.CRITICAL,
        certainty: CERTAINTY.CONFIRMED,
        title: `CI check failed on PR #${pr.number}`,
        explanation: `GitHub reported failing CI check(s) on PR #${pr.number} ("${pr.title}"), linked to ${linkedKeysList}.`,
        evidence: [
          failedNames.length > 0
            ? `Failed check(s): ${failedNames.join(', ')}`
            : 'GitHub check status reported failure.',
          `Linked Jira issue(s): ${linkedKeysList}`,
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction:
          'Inspect the failing CI logs on GitHub, fix the underlying issue, and re-run checks before release.',
        scoreImpact: -SCORING.FAILED_CHECK_PENALTY,
      });
    } else if (ciState === 'success') {
      devActivity.passedChecks += 1;
    } else if (ciState === 'pending') {
      devActivity.pendingChecks += 1;
    } else {
      devActivity.unknownChecks += 1;
      unknowns.push({
        id: makeRiskId('UNKNOWN_CI_STATUS', `PR-${pr.number}`),
        ruleId: 'UNKNOWN_CI_STATUS',
        severity: SEVERITIES.INFO,
        certainty: CERTAINTY.UNKNOWN,
        title: ciPartialError
          ? `CI check status partially unavailable for PR #${pr.number}`
          : `No CI check status reported for PR #${pr.number}`,
        explanation: ciPartialError
          ? `One or more GitHub CI check requests failed for PR #${pr.number} (${(pr.checks?.unavailableSources || []).join(', ') || 'check API error'}). CodeZy cannot confirm checks passed.`
          : `GitHub did not return check runs or commit statuses for PR #${pr.number}. This does not mean checks failed — CI may not be configured or accessible with the current token scopes.`,
        evidence: [
          `PR state: ${pr.state}`,
          `Linked Jira issue(s): ${linkedKeysList}`,
          ...(ciPartialError ? ['GitHub CI partialError: true'] : []),
        ],
        relatedItem: {
          type: 'github_pr',
          key: `PR #${pr.number}`,
          label: `#${pr.number}: ${pr.title}`,
          url: pr.url,
        },
        recommendedAction: ciPartialError
          ? 'Check GitHub API availability or rate limits and retry the analysis.'
          : 'Confirm CI workflows are enabled on this repository and verify token access to checks/statuses.',
        scoreImpact: 0,
      });
    }
  }

  // Flag missing test evidence as UNKNOWN (0 penalty) when release has issues but no test signals
  if (safeIssues.length > 0 && !releaseHasTestCheckRun && issuesWithTestEvidence === 0) {
    unknowns.push({
      id: makeRiskId('UNKNOWN_MISSING_TEST_EVIDENCE', version?.id || 'release'),
      ruleId: 'UNKNOWN_MISSING_TEST_EVIDENCE',
      severity: SEVERITIES.INFO,
      certainty: CERTAINTY.UNKNOWN,
      title: 'No explicit test evidence detected',
      explanation: githubAvailable
        ? 'No linked CI check names or Jira issue labels/types explicitly reference testing or QA verification.'
        : 'GitHub CI checks are not connected, and no Jira issue labels/types explicitly reference testing or QA verification.',
      evidence: [
        `Issues with test signals: 0 of ${safeIssues.length}`,
        `CI test checks detected: ${releaseHasTestCheckRun ? 'Yes' : 'No'}`,
      ],
      relatedItem: version
        ? { type: 'release', key: version.name, label: version.name, url: null }
        : null,
      recommendedAction:
        'Attach test verification results, label QA issues (e.g. "qa", "tested"), or connect GitHub Actions test checks.',
      scoreImpact: 0,
    });
  }

  // Sort risks by severity first, then confirmed before potential
  const severityRank = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const certaintyRank = { confirmed: 0, potential: 1, unknown: 2 };
  risks.sort((a, b) => {
    const sDiff = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
    if (sDiff !== 0) return sDiff;
    return (certaintyRank[a.certainty] ?? 9) - (certaintyRank[b.certainty] ?? 9);
  });

  // Risk summary counts
  const riskCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    confirmed: 0,
    potential: 0,
    unknown: unknowns.length,
    totalRisks: risks.length,
  };
  let confirmedCriticalCount = 0;
  for (const r of risks) {
    if (r.severity in riskCounts) riskCounts[r.severity] += 1;
    if (r.certainty === CERTAINTY.CONFIRMED) {
      riskCounts.confirmed += 1;
      if (r.severity === SEVERITIES.CRITICAL) confirmedCriticalCount += 1;
    } else if (r.certainty === CERTAINTY.POTENTIAL) {
      riskCounts.potential += 1;
    }
  }

  // Calculate Evidence Coverage % (transparent across Jira + GitHub PR + Test signals)
  // - Jira data is always 1/3 when issues exist
  // - GitHub PR link coverage is 1/3 when GitHub connected (else 0); pure non-code releases exempt
  // - Test signal coverage is 1/3 based on share of issues with CI test checks or QA/sign-off metadata
  let evidenceCoverage = 0;
  let codePrCoverage = null;
  let requiredCodePrCoverage = null;
  let testCoverage = 0;
  if (safeIssues.length > 0) {
    const jiraPart = 100;
    if (codeIssuesCount > 0) {
      codePrCoverage = githubAvailable
        ? Math.round((codeIssuesWithStrongPr / codeIssuesCount) * 100)
        : 0;
      requiredCodePrCoverage =
        codeIssuesCount <= EVIDENCE_GATE.READY_FULL_PR_COVERAGE_MAX_CODE_ISSUES
          ? 100
          : EVIDENCE_GATE.READY_MIN_CODE_PR_COVERAGE;
    } else {
      codePrCoverage = null;
      requiredCodePrCoverage = null;
    }
    testCoverage = Math.round((issuesWithTestEvidence / safeIssues.length) * 100);
    const githubPart = codeIssuesCount === 0
      ? (exemptedIssuesWithSignoff > 0 ? 100 : 0)
      : (githubAvailable ? codePrCoverage : 0);
    evidenceCoverage = Math.round((jiraPart + githubPart + testCoverage) / 3);
  }

  // Build structured Evidence Completeness Gate reasons (separate from Readiness Score)
  const evidenceGaps = [];
  if (safeIssues.length === 0) {
    evidenceGaps.push({
      code: 'NO_RELEASE_ISSUES',
      message: 'No Jira issues are assigned to this release.',
    });
  } else if (codeIssuesCount > 0) {
    if (!githubAvailable) {
      evidenceGaps.push({
        code: 'GITHUB_UNAVAILABLE',
        message: 'GitHub development evidence is not connected for code-change issues.',
      });
    } else {
      if (github?.diagnostics?.rateLimited === true) {
        evidenceGaps.push({
          code: 'GITHUB_RATE_LIMITED',
          message: 'GitHub API rate limit was reached during analysis, leaving evidence incomplete.',
        });
      } else if (github?.diagnostics?.partialFailure === true) {
        evidenceGaps.push({
          code: 'GITHUB_PARTIAL_FAILURE',
          message: 'One or more GitHub API sub-requests failed, leaving evidence incomplete.',
        });
      }

      if (github?.diagnostics?.truncated?.prs === true) {
        evidenceGaps.push({
          code: 'GITHUB_PRS_TRUNCATED',
          message: 'GitHub pull request scan reached pagination limits; relevant PRs may be missing.',
        });
      }
      if (github?.diagnostics?.truncated?.enrichTargets === true) {
        evidenceGaps.push({
          code: 'GITHUB_ENRICHMENT_TRUNCATED',
          message: 'Not all matched pull requests could be enriched with review and CI status.',
        });
      }
      if (devActivity.unknownChecks > 0) {
        evidenceGaps.push({
          code: 'UNKNOWN_CI_STATUS',
          message: `${devActivity.unknownChecks} verified pull request(s) have missing or unavailable CI check status.`,
        });
      }
      if (strongPrReviewPartialErrorCount > 0) {
        evidenceGaps.push({
          code: 'REVIEW_PARTIAL_ERROR',
          message: `Review status could not be verified for ${strongPrReviewPartialErrorCount} pull request(s).`,
        });
      }
      if (devActivity.provisionalPrCount > 0) {
        evidenceGaps.push({
          code: 'PROVISIONAL_PR_MATCHES',
          message: `${devActivity.provisionalPrCount} provisional (medium-strength) PR association(s) remain unverified.`,
        });
      }
      if (codePrCoverage < requiredCodePrCoverage) {
        evidenceGaps.push({
          code: 'INSUFFICIENT_CODE_PR_COVERAGE',
          message: `Verified PR coverage is ${codePrCoverage}% (${codeIssuesWithStrongPr}/${codeIssuesCount} code issues); at least ${requiredCodePrCoverage}% is required for Ready.`,
        });
      }
    }

    const testEvidenceSatisfied =
      testCoverage >= EVIDENCE_GATE.READY_MIN_TEST_COVERAGE ||
      (releaseHasTestCheckRun && devActivity.unknownChecks === 0 && codePrCoverage >= requiredCodePrCoverage);

    if (!testEvidenceSatisfied) {
      evidenceGaps.push({
        code: 'INSUFFICIENT_TEST_EVIDENCE',
        message: `Test/QA evidence coverage is ${testCoverage}%; at least ${EVIDENCE_GATE.READY_MIN_TEST_COVERAGE}% (or passing CI test checks on all required verified PRs) is required for Ready.`,
      });
    }
  } else {
    // Pure non-code release: no PR required, but explicit QA/stakeholder sign-off is mandatory
    if (exemptedIssuesWithSignoff === 0) {
      evidenceGaps.push({
        code: 'NON_CODE_SIGNOFF_MISSING',
        message:
          'Pure non-code release requires at least one explicit QA or stakeholder sign-off label (e.g. "qa-passed", "qa-approved", "stakeholder-approved").',
      });
    }
  }

  let evidenceStatus = EVIDENCE_STATUS.INSUFFICIENT;
  if (safeIssues.length === 0) {
    evidenceStatus = EVIDENCE_STATUS.INSUFFICIENT;
  } else if (evidenceGaps.length === 0) {
    evidenceStatus = EVIDENCE_STATUS.COMPLETE;
  } else if (
    codeIssuesCount > 0 &&
    (!githubAvailable || (codeIssuesWithStrongPr === 0 && issuesWithTestEvidence === 0))
  ) {
    evidenceStatus = EVIDENCE_STATUS.INSUFFICIENT;
  } else if (codeIssuesCount === 0) {
    evidenceStatus = EVIDENCE_STATUS.INSUFFICIENT;
  } else {
    evidenceStatus = EVIDENCE_STATUS.PARTIAL;
  }

  // Calculate deterministic 0–100 score
  const scoreBreakdown = Array.from(breakdownMap.values());
  const totalDeduction = scoreBreakdown.reduce((sum, item) => sum + item.appliedImpact, 0);

  let rawScore = null;
  let score = null;
  let cappedByCriticalBlocker = false;
  let readinessLabel = READINESS_LABELS.INSUFFICIENT_EVIDENCE;
  let readinessReason = '';

  // Decision order (Phase 4E):
  // 1. No Jira issues -> Insufficient Evidence
  // 2. Confirmed critical blocker or score < 50 -> At Risk
  // 3. Existing observed non-critical risks/active work -> Needs Attention
  // 4. Evidence completeness gate fails -> Insufficient Evidence
  // 5. All required readiness & evidence conditions pass -> Ready
  if (safeIssues.length === 0) {
    readinessLabel = READINESS_LABELS.INSUFFICIENT_EVIDENCE;
    readinessReason =
      'No Jira issues are assigned to this release, so readiness cannot be evaluated.';
  } else {
    rawScore = Math.max(0, SCORING.BASE_SCORE - totalDeduction);
    score = rawScore;

    if (confirmedCriticalCount > 0 && score > SCORING.CRITICAL_BLOCKER_MAX_SCORE) {
      score = SCORING.CRITICAL_BLOCKER_MAX_SCORE;
      cappedByCriticalBlocker = true;
    }

    const hasObservedNonCriticalRisk =
      unresolvedIssues > 0 ||
      blockedDependencyCount > 0 ||
      devActivity.openPrs > 0 ||
      devActivity.changesRequestedPrs > 0 ||
      devActivity.pendingReviews > 0 ||
      devActivity.pendingChecks > 0 ||
      score < SCORING.READY_MIN_SCORE;

    if (confirmedCriticalCount > 0 || score < SCORING.AT_RISK_BELOW_SCORE) {
      readinessLabel = READINESS_LABELS.AT_RISK;
      readinessReason =
        confirmedCriticalCount > 0
          ? `${confirmedCriticalCount} confirmed critical blocker(s) detected. Score is capped at ${SCORING.CRITICAL_BLOCKER_MAX_SCORE} until resolved.`
          : `Calculated score (${score}/100) is below the ${SCORING.AT_RISK_BELOW_SCORE} threshold due to accumulated release risks.`;
    } else if (hasObservedNonCriticalRisk) {
      readinessLabel = READINESS_LABELS.NEEDS_ATTENTION;
      readinessReason = !githubAvailable
        ? 'No critical blockers detected in Jira, but remaining work and/or missing GitHub evidence require review before releasing.'
        : 'No critical blockers detected, but unresolved issues, open PRs, pending checks, or pending reviews remain before this release is ready.';
    } else if (evidenceGaps.length > 0) {
      readinessLabel = READINESS_LABELS.INSUFFICIENT_EVIDENCE;
      readinessReason = `Observed risk checks show no active blockers (score: ${score}/100), but evidence is incomplete: ${evidenceGaps.map((g) => g.message).join(' ')}`;
    } else {
      readinessLabel = READINESS_LABELS.READY;
      readinessReason =
        codeIssuesCount === 0
          ? `All ${nonCodeIssuesCount} explicitly exempted non-code issue(s) are resolved with QA/stakeholder sign-off and no active blockers remain.`
          : nonCodeIssuesCount > 0
            ? `All release Jira issues are resolved, no active blockers remain, and verified GitHub PR/CI/test evidence meets readiness thresholds (${nonCodeIssuesCount} non-code issue(s) explicitly exempted).`
            : 'All release Jira issues are resolved, no active blockers remain, and connected GitHub PR/CI/test evidence is complete with no failures or unmerged PRs.';
    }
  }

  return {
    analyzedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    project,
    version,
    scoring: {
      baseScore: SCORING.BASE_SCORE,
      rawScore,
      score,
      totalDeduction: safeIssues.length === 0 ? 0 : totalDeduction,
      cappedByCriticalBlocker,
      criticalCapValue: SCORING.CRITICAL_BLOCKER_MAX_SCORE,
      readinessLabel,
      readinessReason,
      evidenceCoverage,
      evidenceStatus,
      evidenceGaps,
      codePrCoverage,
      requiredCodePrCoverage,
      testCoverage,
      nonCodeIssuesCount,
      exemptedIssueKeys,
      breakdown: scoreBreakdown,
      formulaSummary:
        'Start at 100 (when release has ≥1 issue), subtract capped penalties for confirmed and potential risks, cap at 59 if any confirmed critical blocker exists. Missing integrations/evidence deduct 0 points, but Ready requires passing the deterministic evidence completeness gate.',
    },
    stats: {
      totalIssues: safeIssues.length,
      resolvedIssues,
      unresolvedIssues,
      unresolvedCriticalCount,
      unresolvedHighCount,
      unresolvedStandardCount,
      blockedDependencyCount,
      overdueIssueCount,
      unassignedUnresolvedCount,
      codeIssuesCount,
      codeIssuesWithStrongPr,
      nonCodeIssuesCount,
      issuesWithLinkedPr,
      issuesWithTestEvidence,
      totalRepoPrsAvailable: pullRequests.length,
    },
    riskCounts,
    risks,
    unknowns,
    devActivity,
    unverifiedPrEvidence,
  };
}

/**
 * Filter a full release analysis down to one specific Jira issue for the Issue Panel.
 */
export function buildIssuePanelAnalysis({ issue, releaseAnalyses = [], github = null }) {
  if (!issue) return null;

  const githubAvailable = isGithubEvidenceAvailable(github);
  const linkedPrs =
    githubAvailable && Array.isArray(github?.matchedByIssue?.[issue.key])
      ? github.matchedByIssue[issue.key]
      : [];

  // Re-run the exact same deterministic risk engine scoped to this single issue
  const singleAssessment = analyzeRelease({
    project: { key: issue.projectKey, name: issue.projectKey },
    version: issue.fixVersions?.[0] || null,
    issues: [issue],
    github: githubAvailable
      ? {
          ...github,
          matchedByIssue: { [issue.key]: linkedPrs },
        }
      : github,
  });

  const memberships = (issue.fixVersions || []).map((version) => {
    const match = releaseAnalyses.find((r) => r.version?.id === version.id);
    return {
      ...version,
      releaseReadinessLabel: match?.scoring?.readinessLabel || null,
      releaseReadinessScore: match?.scoring?.score ?? null,
    };
  });

  const issueActions = [];
  const seenIssueActions = new Set();
  const addIssueAction = (action) => {
    const cleanAction = typeof action === 'string' ? action.trim() : '';
    if (!cleanAction || seenIssueActions.has(cleanAction)) return;
    seenIssueActions.add(cleanAction);
    issueActions.push(cleanAction);
  };

  for (const risk of singleAssessment.risks) {
    if (risk?.relatedItem?.type === 'jira_issue' && risk.relatedItem.key === issue.key) {
      addIssueAction(risk.recommendedAction);
    } else if (risk?.relatedItem?.type === 'release') {
      addIssueAction(risk.recommendedAction);
    }
  }

  for (const unknown of singleAssessment.unknowns) {
    if (unknown?.relatedItem?.type === 'jira_issue' && unknown.relatedItem.key === issue.key) {
      addIssueAction(unknown.recommendedAction);
    }
  }

  if (!issue.isResolved && issueActions.length === 0) {
    addIssueAction(
      'Verify the issue status and required Jira evidence; no release-critical risk or issue-specific missing evidence was detected.'
    );
  }

  return {
    issue,
    isTrackedInRelease: memberships.length > 0,
    releases: memberships,
    linkedPrs,
    githubStatus: singleAssessment.devActivity,
    risks: singleAssessment.risks,
    unknowns: singleAssessment.unknowns,
    recommendations: issueActions.slice(0, 5),
    analyzedAt: singleAssessment.analyzedAt,
  };
}
