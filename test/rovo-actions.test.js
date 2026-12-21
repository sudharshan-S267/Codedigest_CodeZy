import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeReleaseForRovo,
  getIssueRiskForRovo,
  listProjectReleases,
} from '../src/resolvers/rovo-actions.js';
import { analyzeRelease, buildIssuePanelAnalysis } from '../src/core/risk-engine.js';
import { GITHUB_STATUS, READINESS_LABELS } from '../src/core/constants.js';

describe('Rovo agent action handlers', () => {
  it('listProjectReleases validates projectKey and returns formatted versions', async () => {
    const invalid = await listProjectReleases({ projectKey: 'invalid key!' }, {});
    assert.ok(invalid.error);

    const valid = await listProjectReleases(
      { projectKey: 'kan' },
      {},
      {
        fetchProjectVersionsFn: async (key) => {
          assert.equal(key, 'KAN');
          return {
            truncated: false,
            versions: [
              { id: '100', name: 'CodeZy Demo v1.0', status: 'unreleased', releaseDate: '2026-12-30', overdue: false },
            ],
          };
        },
      }
    );

    assert.equal(valid.projectKey, 'KAN');
    assert.equal(valid.totalVersions, 1);
    assert.equal(valid.versions[0].name, 'CodeZy Demo v1.0');
  });

  it('analyzeReleaseForRovo returns exact deterministic readiness score, label, and evidence gaps', async () => {
    const project = { id: '1', key: 'KAN', name: 'CodeZy Demo' };
    const version = { id: '100', name: 'CodeZy Demo v1.0', status: 'unreleased', releaseDate: '2026-12-30' };
    const issues = [
      {
        key: 'KAN-6',
        summary: 'Release evidence tracking',
        issueType: 'Story',
        status: 'Done',
        statusCategory: 'done',
        isResolved: true,
        priority: 'High',
        labels: [],
        assignee: 'Alex',
        dueDate: null,
        dependencies: { blockedBy: [], blocks: [] },
        url: 'https://sudharshan16.atlassian.net/browse/KAN-6',
      },
    ];
    const github = {
      status: GITHUB_STATUS.NOT_CONFIGURED,
      message: 'No GitHub repo configured.',
      repo: null,
      pullRequests: [],
      matchedByIssue: {},
      totalRepoPrsScanned: 0,
    };

    const deterministicAnalysis = analyzeRelease({ project, version, issues, github });

    const rovoResult = await analyzeReleaseForRovo(
      { projectKey: 'KAN', versionIdOrName: 'codezy demo v1.0' },
      { siteUrl: 'https://sudharshan16.atlassian.net' },
      {
        fetchProjectVersionsFn: async () => ({ versions: [version], truncated: false }),
        runFullReleaseAnalysisFn: async () => ({
          analysis: deterministicAnalysis,
          issues,
        }),
      }
    );

    assert.equal(rovoResult.readinessScore, deterministicAnalysis.scoring.score);
    assert.equal(rovoResult.readinessLabel, READINESS_LABELS.INSUFFICIENT_EVIDENCE);
    assert.equal(rovoResult.evidenceCoveragePercent, 33);
    assert.equal(rovoResult.evidenceStatus, deterministicAnalysis.scoring.evidenceStatus);
    assert.deepEqual(rovoResult.evidenceGaps, deterministicAnalysis.scoring.evidenceGaps);
    assert.equal(rovoResult.githubStatus.available, false);
  });

  it('analyzeReleaseForRovo reports available releases when requested version is not found', async () => {
    const res = await analyzeReleaseForRovo(
      { projectKey: 'KAN', versionIdOrName: 'v9.9.9' },
      {},
      {
        fetchProjectVersionsFn: async () => ({
          versions: [{ id: '100', name: 'CodeZy Demo v1.0', status: 'unreleased' }],
          truncated: false,
        }),
      }
    );

    assert.ok(res.error.includes('v9.9.9'));
    assert.deepEqual(res.availableReleases, ['CodeZy Demo v1.0 (id: 100)']);
  });

  it('getIssueRiskForRovo returns issue intelligence matching deterministic engine', async () => {
    const issue = {
      key: 'KAN-6',
      projectKey: 'KAN',
      summary: 'Release evidence tracking',
      issueType: 'Story',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      isResolved: false,
      priority: 'High',
      assignee: 'Alex',
      dueDate: null,
      labels: [],
      fixVersions: [{ id: '100', name: 'CodeZy Demo v1.0', released: false, archived: false }],
      dependencies: { blockedBy: [], blocks: [] },
      url: 'https://sudharshan16.atlassian.net/browse/KAN-6',
    };

    const intelligence = buildIssuePanelAnalysis({
      issue,
      releaseAnalyses: [],
      github: {
        status: GITHUB_STATUS.NOT_CONFIGURED,
        message: 'Not configured',
        repo: null,
        pullRequests: [],
        matchedByIssue: {},
        totalRepoPrsScanned: 0,
      },
    });

    const rovoIssue = await getIssueRiskForRovo(
      { issueKey: 'kan-6' },
      {},
      {
        runIssueIntelligenceFn: async ({ issueKey }) => {
          assert.equal(issueKey, 'KAN-6');
          return intelligence;
        },
      }
    );

    assert.equal(rovoIssue.issue.key, 'KAN-6');
    assert.equal(rovoIssue.githubStatus, GITHUB_STATUS.NOT_CONFIGURED);
    assert.equal(rovoIssue.risks.length, intelligence.risks.length);
  });
});
