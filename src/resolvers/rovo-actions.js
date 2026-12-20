/**
 * Genuine Atlassian Rovo Agent action handlers for CodeZy — AI Release Sentinel.
 *
 * All actions are read-only (`actionVerb: GET`) and reuse the exact same
 * backend Jira, GitHub, and deterministic risk-engine services as the UI.
 * Every response strictly separates verified facts, risks, evidence gaps,
 * unverified associations, and missing evidence — never recalculating scores.
 */

import { JIRA_PROJECT_KEY_REGEX } from '../core/constants.js';
import { runFullReleaseAnalysis, runIssueIntelligence } from '../services/analysis-service.js';
import { fetchProjectVersions } from '../services/jira-service.js';

function validateProjectKeyInput(rawProjectKey) {
  const projectKey = String(rawProjectKey || '').trim().toUpperCase();
  if (!projectKey || !JIRA_PROJECT_KEY_REGEX.test(projectKey)) {
    return null;
  }
  return projectKey;
}

/**
 * List available Jira versions/releases for a project so Rovo knows exact version IDs.
 */
export async function listProjectReleases(payload, context, deps = {}) {
  try {
    const projectKey = validateProjectKeyInput(payload?.projectKey);
    if (!projectKey) {
      return {
        error: 'Please provide a valid Jira project key (for example: PROJ or CODE).',
      };
    }

    const fetchVersionsFn = deps.fetchProjectVersionsFn || fetchProjectVersions;
    const { versions, truncated } = await fetchVersionsFn(projectKey);
    return {
      projectKey,
      totalVersions: versions.length,
      truncated,
      versions: versions.slice(0, 50).map((v) => ({
        id: v.id,
        name: v.name,
        status: v.status,
        releaseDate: v.releaseDate || 'Not set',
        overdue: v.overdue,
      })),
    };
  } catch (err) {
    return {
      error: err?.message || 'Unable to load Jira project releases.',
    };
  }
}

/**
 * Run deterministic release-readiness analysis for a project version (by ID or name).
 */
export async function analyzeReleaseForRovo(payload, context, deps = {}) {
  try {
    const projectKey = validateProjectKeyInput(payload?.projectKey);
    const versionInput = String(payload?.versionIdOrName || '').trim();

    if (!projectKey) {
      return {
        error: 'Please provide a valid Jira project key (for example: PROJ or CODE).',
      };
    }
    if (!versionInput) {
      return {
        error: 'Both projectKey and versionIdOrName are required.',
      };
    }

    const fetchVersionsFn = deps.fetchProjectVersionsFn || fetchProjectVersions;
    const runAnalysisFn = deps.runFullReleaseAnalysisFn || runFullReleaseAnalysis;

    const { versions } = await fetchVersionsFn(projectKey);
    const matchedVersion =
      versions.find((v) => v.id === versionInput) ||
      versions.find((v) => v.name.toLowerCase() === versionInput.toLowerCase());

    if (!matchedVersion) {
      return {
        error: `Release "${versionInput}" was not found in project ${projectKey}.`,
        availableReleases: versions.slice(0, 20).map((v) => `${v.name} (id: ${v.id})`),
      };
    }

    const result = await runAnalysisFn({
      projectKey,
      versionId: matchedVersion.id,
      contextSiteUrl: context?.siteUrl || null,
    });

    const { analysis } = result;
    const unverifiedPrEvidence = Array.isArray(analysis.unverifiedPrEvidence)
      ? analysis.unverifiedPrEvidence.slice(0, 12).map((item) => ({
          number: item.number,
          state: item.state,
          highestStrength: item.highestStrength,
          reasons: Array.isArray(item.reasons) ? item.reasons : [],
          reviewStatus: item.reviewStatus || 'unknown',
          ciStatus: item.ciStatus || 'unknown',
          hasObservedFailure: Boolean(item.hasObservedFailure),
          issueKeys: Array.isArray(item.issueKeys) ? item.issueKeys : [],
          url: item.url || null,
        }))
      : [];

    return {
      project: `${analysis.project.name} (${analysis.project.key})`,
      release: `${analysis.version.name} (${analysis.version.status})`,
      releaseDate: analysis.version.releaseDate || 'Not set',
      analyzedAt: analysis.analyzedAt,
      readinessLabel: analysis.scoring.readinessLabel,
      readinessScore: analysis.scoring.score,
      readinessReason: analysis.scoring.readinessReason,
      evidenceCoveragePercent: analysis.scoring.evidenceCoverage,
      evidenceStatus: analysis.scoring.evidenceStatus || 'insufficient',
      evidenceGaps: Array.isArray(analysis.scoring.evidenceGaps)
        ? analysis.scoring.evidenceGaps
        : [],
      codePrCoverage: analysis.scoring.codePrCoverage ?? null,
      requiredCodePrCoverage: analysis.scoring.requiredCodePrCoverage ?? null,
      testCoverage: analysis.scoring.testCoverage ?? null,
      nonCodeIssuesCount: analysis.scoring.nonCodeIssuesCount ?? 0,
      exemptedIssueKeys: Array.isArray(analysis.scoring.exemptedIssueKeys)
        ? analysis.scoring.exemptedIssueKeys
        : [],
      cappedByCriticalBlocker: analysis.scoring.cappedByCriticalBlocker,
      scoreFormulaNote: analysis.scoring.formulaSummary,
      jiraSummary: analysis.stats,
      riskCounts: analysis.riskCounts,
      githubStatus: {
        available: analysis.devActivity.available,
        status: analysis.devActivity.status,
        repo: analysis.devActivity.repo,
        message: analysis.devActivity.message,
        matchedPrCount: analysis.devActivity.matchedPrCount,
        openPrs: analysis.devActivity.openPrs,
        pendingReviews: analysis.devActivity.pendingReviews,
        failedChecks: analysis.devActivity.failedChecks,
        mergedPrs: analysis.devActivity.mergedPrs,
        provisionalPrCount: analysis.devActivity.provisionalPrCount ?? 0,
        weakPrCount: analysis.devActivity.weakPrCount ?? 0,
        closedUnmergedPrs: analysis.devActivity.closedUnmergedPrs ?? 0,
        unknownChecks: analysis.devActivity.unknownChecks ?? 0,
      },
      unverifiedPrEvidence,
      topRisks: analysis.risks.slice(0, 12).map((r) => ({
        severity: r.severity,
        certainty: r.certainty,
        title: r.title,
        explanation: r.explanation,
        evidence: r.evidence,
        relatedKey: r.relatedItem?.key || null,
        url: r.relatedItem?.url || null,
        recommendedAction: r.recommendedAction,
      })),
      missingEvidence: analysis.unknowns.slice(0, 10).map((u) => ({
        title: u.title,
        explanation: u.explanation,
      })),
    };
  } catch (err) {
    return {
      error: err?.message || 'Unable to analyze release.',
    };
  }
}

/**
 * Inspect release risk intelligence for one specific Jira issue.
 */
export async function getIssueRiskForRovo(payload, context, deps = {}) {
  try {
    const issueKey = String(payload?.issueKey || '').trim().toUpperCase();
    if (!issueKey) {
      return {
        error: 'Please provide a Jira issue key (for example: PROJ-12).',
      };
    }

    const runIssueFn = deps.runIssueIntelligenceFn || runIssueIntelligence;
    const intelligence = await runIssueFn({
      issueKey,
      contextSiteUrl: context?.siteUrl || null,
    });

    return {
      issue: {
        key: intelligence.issue.key,
        summary: intelligence.issue.summary,
        status: intelligence.issue.status,
        priority: intelligence.issue.priority,
        assignee: intelligence.issue.assignee || 'Unassigned',
        dueDate: intelligence.issue.dueDate || 'Not set',
        url: intelligence.issue.url,
      },
      isTrackedInRelease: intelligence.isTrackedInRelease,
      releases: intelligence.releases.map((r) => ({
        name: r.name,
        status: r.status,
        releaseDate: r.releaseDate || 'Not set',
        releaseReadinessLabel: r.releaseReadinessLabel,
        releaseReadinessScore: r.releaseReadinessScore,
      })),
      githubStatus: intelligence.githubStatus.status,
      linkedPrs: intelligence.linkedPrs.map((pr) => ({
        number: pr.number,
        title: pr.title,
        state: pr.state,
        reviewStatus: pr.review?.status || 'unknown',
        ciStatus: pr.checks?.status || 'unknown',
        matchSource: pr.matchSources?.[intelligence.issue.key] || 'verified',
        matchStrength: pr.matchStrength?.[intelligence.issue.key] || null,
        matchDetails: pr.matchDetails?.[intelligence.issue.key] || null,
        partialError: {
          review: Boolean(pr.review?.partialError),
          checks: Boolean(pr.checks?.partialError),
        },
        url: pr.url,
      })),
      risks: intelligence.risks.map((r) => ({
        severity: r.severity,
        certainty: r.certainty,
        title: r.title,
        explanation: r.explanation,
        recommendedAction: r.recommendedAction,
      })),
      missingEvidence: intelligence.unknowns.map((u) => u.title),
    };
  } catch (err) {
    return {
      error: err?.message || 'Unable to inspect Jira issue.',
    };
  }
}
