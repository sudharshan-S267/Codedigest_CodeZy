/**
 * Deterministic Markdown Release Report & Fallback Summary Builder.
 *
 * Generates a factual, management-ready release report strictly from the
 * deterministic risk engine output. Used both as the standalone report export
 * and as the graceful fallback when Google Gemini is not configured or fails.
 */

import {
  buildJiraIssueUrl,
  sanitizeHttpUrl,
  validateTrustedJiraSiteUrl,
} from './jira-normalizer.js';

export function buildDeterministicSummary(analysis) {
  if (!analysis || !analysis.scoring) {
    return {
      overallAssessment: 'No release analysis is available yet.',
      mainBlockers: [],
      prioritizedActions: ['Select a Jira project and release to run an analysis.'],
      missingEvidence: [],
      managementSummary: 'Unable to generate a summary without release data.',
      generatedBy: 'deterministic',
    };
  }

  const { scoring, stats, riskCounts, risks, unknowns, version, project, devActivity, unverifiedPrEvidence = [] } = analysis;
  const releaseLabel = version?.name || 'Selected release';
  const projectLabel = project?.name || project?.key || 'Project';
  const scoreDisplay = scoring.score === null ? 'N/A' : `${scoring.score}/100`;

  const criticalAndHigh = risks
    .filter((r) => r.severity === 'critical' || r.severity === 'high')
    .slice(0, 5);

  const mainBlockers = criticalAndHigh.map(
    (r) => `[${r.severity.toUpperCase()} / ${r.certainty}] ${r.title}`
  );

  const prioritizedActions = [];
  const seenActions = new Set();
  for (const r of risks) {
    if (seenActions.has(r.recommendedAction)) continue;
    seenActions.add(r.recommendedAction);
    prioritizedActions.push(`${r.relatedItem?.key ? `${r.relatedItem.key}: ` : ''}${r.recommendedAction}`);
    if (prioritizedActions.length >= 6) break;
  }

  if (prioritizedActions.length === 0 && unknowns.length > 0) {
    prioritizedActions.push(unknowns[0].recommendedAction);
  }
  if (prioritizedActions.length === 0) {
    prioritizedActions.push('No immediate blockers detected; perform final stakeholder sign-off before releasing.');
  }

  const missingEvidence = [
    ...(Array.isArray(scoring.evidenceGaps) ? scoring.evidenceGaps.map((g) => g.message) : []),
    ...unknowns.map((u) => u.title),
  ].slice(0, 8);

  const overallAssessment =
    stats.totalIssues === 0
      ? `${releaseLabel} in ${projectLabel} has 0 assigned Jira issues. Readiness is "${scoring.readinessLabel}".`
      : `${releaseLabel} in ${projectLabel} is assessed as "${scoring.readinessLabel}" (score: ${scoreDisplay}, evidence status: ${scoring.evidenceStatus || 'insufficient'}, evidence coverage: ${scoring.evidenceCoverage}%). ${scoring.readinessReason}`;

  const managementSummary = [
    `Release ${releaseLabel} (${projectLabel}) — Verdict: ${scoring.readinessLabel} (${scoreDisplay}, evidence: ${scoring.evidenceStatus || 'insufficient'}).`,
    `${stats.resolvedIssues} of ${stats.totalIssues} Jira issues are Done; ${riskCounts.confirmed} confirmed risk(s) and ${riskCounts.potential} potential risk(s) were detected.`,
    scoring.nonCodeIssuesCount > 0
      ? `Explicit non-code exemptions: ${scoring.nonCodeIssuesCount} (${(scoring.exemptedIssueKeys || []).join(', ')}).`
      : '',
    unverifiedPrEvidence.length > 0
      ? `Unverified/provisional/closed PR associations: ${unverifiedPrEvidence.length}.`
      : '',
    devActivity?.available
      ? `GitHub (${devActivity.repo || 'connected'}): ${devActivity.matchedPrCount} verified linked PR(s), ${devActivity.openPrs} open, ${devActivity.failedChecks} failed CI check(s), ${devActivity.mergedPrs} merged.`
      : `GitHub development evidence is not connected (${devActivity?.status || 'not_configured'}).`,
  ].filter(Boolean).join(' ');

  return {
    overallAssessment,
    mainBlockers,
    prioritizedActions,
    missingEvidence,
    managementSummary,
    generatedBy: 'deterministic',
  };
}

function sanitizeMarkdownInline(text) {
  return String(text || '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildMarkdownReport(analysis, aiSummary = null, trustedOrigin = null) {
  if (!analysis || !analysis.scoring) {
    return '# CodeZy Release Readiness Report\n\nNo analysis data available.';
  }

  // If a trustedOrigin was explicitly supplied (from Jira serverInfo / Forge context),
  // validate it strictly and fail closed if malformed or non-HTTPS.
  const hasExplicitTrustedOrigin = trustedOrigin !== null && trustedOrigin !== undefined && trustedOrigin !== '';
  const verifiedTrustedOrigin = hasExplicitTrustedOrigin
    ? validateTrustedJiraSiteUrl(trustedOrigin, trustedOrigin)
    : null;

  const { scoring, stats, riskCounts, risks, unknowns, devActivity, project, version, analyzedAt, unverifiedPrEvidence = [] } = analysis;
  const summary = aiSummary?.status === 'ok' && aiSummary.summary
    ? aiSummary.summary
    : buildDeterministicSummary(analysis);

  const scoreText = scoring.score === null ? 'N/A' : `${scoring.score}/100`;
  const lines = [
    `# CodeZy Release Readiness Report`,
    '',
    `- **Project:** ${project ? `${sanitizeMarkdownInline(project.name)} (${sanitizeMarkdownInline(project.key)})` : 'Unknown'}`,
    `- **Release / Version:** ${version ? `${sanitizeMarkdownInline(version.name)} (${sanitizeMarkdownInline(version.status)})` : 'Unknown'}`,
    `- **Target Release Date:** ${version?.releaseDate || 'Not set'}`,
    `- **Analyzed At:** ${analyzedAt}`,
    `- **Readiness Verdict:** **${scoring.readinessLabel}** (Readiness Score: **${scoreText}**, Evidence Status: **${scoring.evidenceStatus || 'insufficient'}**, Coverage: **${scoring.evidenceCoverage}%**)`,
    `- **Summary Source:** ${aiSummary?.status === 'ok' ? `Google Gemini (${aiSummary.model}) — score computed deterministically` : 'Deterministic risk engine (no AI call)'}`,
    '',
    `## Overall Assessment`,
    sanitizeMarkdownInline(summary.overallAssessment),
    '',
    `## Scoring Breakdown (Deterministic)`,
    `Base score: ${scoring.baseScore} | Total deductions: -${scoring.totalDeduction}${scoring.cappedByCriticalBlocker ? ` | Capped at ${scoring.criticalCapValue} due to confirmed critical blocker` : ''}`,
    '',
  ];

  if (scoring.breakdown.length === 0) {
    lines.push('- No point deductions applied.');
  } else {
    for (const row of scoring.breakdown) {
      const capNote = row.cap != null && row.rawImpact > row.cap ? ` (capped from -${row.rawImpact} at -${row.cap})` : '';
      lines.push(`- ${row.label}: ${row.count} × -${row.unitPenalty} = **-${row.appliedImpact}**${capNote} [${row.certainty}]`);
    }
  }

  lines.push(
    '',
    `## Release Metrics`,
    `- Jira issues: ${stats.totalIssues} total (${stats.resolvedIssues} resolved, ${stats.unresolvedIssues} unresolved)`,
    `- Verified code PR coverage: ${scoring.codePrCoverage === null ? 'N/A (pure non-code release)' : `${scoring.codePrCoverage}%`}${scoring.requiredCodePrCoverage !== null ? ` (required: ${scoring.requiredCodePrCoverage}%)` : ''}`,
    `- Test/QA coverage: ${scoring.testCoverage ?? 0}%`,
    `- Explicit non-code exemptions: ${scoring.nonCodeIssuesCount || 0}${(scoring.exemptedIssueKeys || []).length > 0 ? ` (${scoring.exemptedIssueKeys.join(', ')})` : ''}`,
    `- Risks: ${riskCounts.critical} critical, ${riskCounts.high} high, ${riskCounts.medium} medium, ${riskCounts.low} low (${riskCounts.confirmed} confirmed, ${riskCounts.potential} potential)`,
    `- Unknown / Missing evidence items: ${unknowns.length}`,
    `- GitHub status: ${devActivity?.available ? `Connected (${sanitizeMarkdownInline(devActivity.repo)}) — ${devActivity.matchedPrCount} verified linked PR(s), ${devActivity.openPrs} open, ${devActivity.pendingReviews} pending review, ${devActivity.failedChecks} failed CI, ${devActivity.mergedPrs} merged, ${devActivity.provisionalPrCount || 0} provisional, ${devActivity.weakPrCount || 0} weak, ${devActivity.closedUnmergedPrs || 0} closed-unmerged` : `${sanitizeMarkdownInline(devActivity?.status || 'not_configured')} — ${sanitizeMarkdownInline(devActivity?.message || 'Not connected')}`}`,
    ''
  );

  lines.push('## Evidence Completeness Gate');
  if (Array.isArray(scoring.evidenceGaps) && scoring.evidenceGaps.length > 0) {
    for (const gap of scoring.evidenceGaps) {
      lines.push(`- **[${sanitizeMarkdownInline(gap.code)}]** ${sanitizeMarkdownInline(gap.message)}`);
    }
  } else {
    lines.push('- All required evidence gates passed.');
  }
  lines.push('');

  lines.push('## Explicit Non-Code Exemptions');
  if ((scoring.exemptedIssueKeys || []).length > 0) {
    lines.push(`- ${scoring.nonCodeIssuesCount} issue(s) explicitly exempted from PR coverage: ${scoring.exemptedIssueKeys.join(', ')}`);
  } else {
    lines.push('- None.');
  }
  lines.push('');

  lines.push('## Main Risks');
  if (risks.length === 0) {
    lines.push('- No confirmed or potential risks detected from available evidence.');
  } else {
    for (const risk of risks.slice(0, 15)) {
      let safeUrl = null;
      if (risk.relatedItem?.url) {
        if (risk.relatedItem.type === 'jira_issue' && risk.relatedItem.key) {
          // Ensure Markdown report Jira links match the verified tenant origin
          // (or *.atlassian.net when no explicit trustedOrigin was provided).
          if (hasExplicitTrustedOrigin && !verifiedTrustedOrigin) {
            safeUrl = null;
          } else {
            const candidateOrigin = (() => {
              try {
                return new URL(risk.relatedItem.url).origin;
              } catch {
                return null;
              }
            })();
            safeUrl = buildJiraIssueUrl(
              candidateOrigin,
              risk.relatedItem.key,
              verifiedTrustedOrigin
            );
          }
        } else {
          safeUrl = sanitizeHttpUrl(risk.relatedItem.url);
        }
      }
      const linkSuffix = safeUrl ? ` (${safeUrl})` : '';
      lines.push(`- **[${sanitizeMarkdownInline(String(risk.severity || '').toUpperCase())} | ${sanitizeMarkdownInline(risk.certainty)}]** ${sanitizeMarkdownInline(risk.title)}${linkSuffix}`);
      lines.push(`  - *Why:* ${sanitizeMarkdownInline(risk.explanation)}`);
      lines.push(`  - *Action:* ${sanitizeMarkdownInline(risk.recommendedAction)}`);
    }
    if (risks.length > 15) {
      lines.push(`- ...and ${risks.length - 15} additional risk(s) shown in the CodeZy dashboard.`);
    }
  }

  lines.push('', '## Missing / Unknown Evidence (0 Score Penalty)');
  if (unknowns.length === 0) {
    lines.push('- No missing evidence gaps flagged.');
  } else {
    for (const item of unknowns.slice(0, 10)) {
      lines.push(`- ${sanitizeMarkdownInline(item.title)}: ${sanitizeMarkdownInline(item.explanation)}`);
    }
    if (unknowns.length > 10) {
      lines.push(`- ...and ${unknowns.length - 10} additional unknown item(s).`);
    }
  }

  lines.push('', '## Unverified / Provisional / Closed-Unmerged PR Associations');
  if (unverifiedPrEvidence.length === 0) {
    lines.push('- None.');
  } else {
    for (const item of unverifiedPrEvidence.slice(0, 10)) {
      const failureNote = item.hasObservedFailure
        ? ` — **Observed failure:** review=${item.reviewStatus}, CI=${item.ciStatus} (verify manually)`
        : '';
      lines.push(
        `- PR #${item.number} (${sanitizeMarkdownInline(item.state)}, strength: ${sanitizeMarkdownInline(item.highestStrength)}, reason: ${sanitizeMarkdownInline((item.reasons || []).join(', '))}) — Jira key(s): ${sanitizeMarkdownInline((item.issueKeys || []).join(', '))}${failureNote}`
      );
    }
    if (unverifiedPrEvidence.length > 10) {
      lines.push(`- ...and ${unverifiedPrEvidence.length - 10} additional unverified association(s).`);
    }
  }

  lines.push('', '## Recommended Next Actions');
  for (const action of summary.prioritizedActions || []) {
    lines.push(`1. ${sanitizeMarkdownInline(action)}`);
  }

  lines.push(
    '',
    '---',
    '*Generated by CodeZy — AI Release Sentinel. The 0–100 readiness score is always calculated deterministically from real Jira and GitHub evidence and never guarantees release safety.*'
  );

  return lines.join('\n');
}
