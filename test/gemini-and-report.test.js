import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRelease } from '../src/core/risk-engine.js';
import { buildDeterministicSummary, buildMarkdownReport } from '../src/core/report-builder.js';
import { sanitizeGeminiResponse } from '../src/services/gemini-service.js';
import { GITHUB_STATUS } from '../src/core/constants.js';

const sampleAnalysis = analyzeRelease({
  project: { id: '1', key: 'CODE', name: 'CodeZy' },
  version: { id: '10', name: 'v1.0.0', status: 'unreleased', releaseDate: '2026-12-25' },
  issues: [
    {
      id: '100',
      key: 'CODE-1',
      summary: 'Blocker crash',
      issueType: 'Bug',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      isResolved: false,
      priority: 'Highest',
      assignee: 'Sam',
      dueDate: null,
      labels: [],
      projectKey: 'CODE',
      dependencies: { blockedBy: [], blocks: [], otherLinks: [] },
      url: 'https://demo.atlassian.net/browse/CODE-1',
    },
  ],
  github: { status: GITHUB_STATUS.NOT_CONFIGURED, message: 'GitHub not connected' },
  now: new Date('2026-12-20T05:00:00Z'),
});

describe('gemini grounding guardrails and deterministic report builder', () => {
  it('filters hallucinated Jira issue keys and preserves deterministic score', () => {
    const rawGeminiOutput = JSON.stringify({
      overallAssessment: 'Release v1.0.0 is At Risk due to CODE-1.',
      mainBlockers: [
        'CODE-1 is an unresolved Highest priority bug.',
        'CODE-999 is supposedly broken (HALLUCINATED).',
      ],
      prioritizedActions: [
        'Fix CODE-1 before release.',
        'Close CODE-888 immediately.',
      ],
      missingEvidence: ['GitHub repository is not connected.'],
      managementSummary: 'Hold release until CODE-1 is resolved.',
      readinessScore: 100, // attempt by AI to override score
      readinessLabel: 'Ready', // attempt by AI to override label
    });

    const sanitized = sanitizeGeminiResponse(rawGeminiOutput, sampleAnalysis, ['CODE-1']);
    assert.equal(sanitized.mainBlockers.length, 1);
    assert.match(sanitized.mainBlockers[0], /CODE-1/);
    assert.equal(sanitized.prioritizedActions.length, 1);
    assert.match(sanitized.prioritizedActions[0], /CODE-1/);
    // Deterministic score and label MUST NOT be overwritten
    assert.equal(sanitized.readinessScore, 59);
    assert.equal(sanitized.readinessLabel, 'At Risk');
    assert.equal(sanitized.generatedBy, 'gemini');
  });

  it('builds a clean deterministic summary and Markdown report without AI', () => {
    const summary = buildDeterministicSummary(sampleAnalysis);
    assert.equal(summary.generatedBy, 'deterministic');
    assert.ok(summary.mainBlockers.length > 0);
    assert.ok(summary.missingEvidence.length > 0);

    const markdown = buildMarkdownReport(sampleAnalysis, null);
    assert.match(markdown, /# CodeZy Release Readiness Report/);
    assert.match(markdown, /59\/100/);
    assert.match(markdown, /At Risk/);
    assert.match(markdown, /CODE-1/);
    assert.match(markdown, /0 Score Penalty/);
  });
});
