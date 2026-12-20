/**
 * Backend resolvers for the CodeZy Global Page (`jira:globalPage`).
 *
 * Every resolver validates inputs, relies on Jira `.asUser()` authorization,
 * never exposes secret keys/tokens to the frontend, and returns structured
 * `{ ok, data }` / `{ ok: false, error }` responses so the UI handles errors cleanly.
 */

import Resolver from '@forge/resolver';
import { JIRA_PROJECT_KEY_REGEX } from '../core/constants.js';
import { buildDeterministicSummary, buildMarkdownReport } from '../core/report-builder.js';
import { runFullReleaseAnalysis } from '../services/analysis-service.js';
import { assertCanAdminProject, assertCanBrowseProject, checkUserProjectPermissions } from '../services/auth-service.js';
import {
  getBackendIntegrationFlags,
  getProjectRepoConfig,
  setProjectRepoConfig,
} from '../services/config-service.js';
import { generateReleaseAiSummary } from '../services/gemini-service.js';
import { authorizeGithubRepoTest, testGithubConnection } from '../services/github-service.js';
import { fetchAllProjects, fetchProjectVersions } from '../services/jira-service.js';

const resolver = new Resolver();

function formatError(err, fallback = 'An unexpected error occurred.') {
  return {
    ok: false,
    code: err?.code || 'ERROR',
    error: err?.message || fallback,
  };
}

resolver.define('getProjects', async () => {
  try {
    const result = await fetchAllProjects();
    return { ok: true, ...result };
  } catch (err) {
    return formatError(err, 'Unable to load Jira projects.');
  }
});

resolver.define('getProjectVersions', async ({ payload }) => {
  try {
    const projectKey = String(payload?.projectKey || '').trim().toUpperCase();
    if (!JIRA_PROJECT_KEY_REGEX.test(projectKey)) {
      return {
        ok: false,
        code: 'INVALID_PROJECT_KEY',
        error: 'A valid Jira project key is required.',
      };
    }
    const result = await fetchProjectVersions(projectKey);
    return { ok: true, ...result };
  } catch (err) {
    return formatError(err, 'Unable to load project releases.');
  }
});

resolver.define('analyzeRelease', async ({ payload, context }) => {
  try {
    // M-3: never trust frontend payload.siteUrl; use trusted Forge context only.
    const result = await runFullReleaseAnalysis({
      projectKey: payload?.projectKey,
      versionId: payload?.versionId,
      contextSiteUrl: context?.siteUrl || null,
    });
    const deterministicSummary = buildDeterministicSummary(result.analysis);
    return {
      ok: true,
      ...result,
      deterministicSummary,
    };
  } catch (err) {
    return formatError(err, 'Unable to analyze this release.');
  }
});

resolver.define('generateAiSummary', async ({ payload, context }) => {
  try {
    // Re-run analysis on the backend so AI only ever sees verified server-side facts,
    // never client-supplied scores or tampered issue arrays.
    // M-3: never trust frontend payload.siteUrl; use trusted Forge context only.
    const result = await runFullReleaseAnalysis({
      projectKey: payload?.projectKey,
      versionId: payload?.versionId,
      contextSiteUrl: context?.siteUrl || null,
    });
    const aiResult = await generateReleaseAiSummary(result.analysis, result.issues);
    const reportMarkdown = buildMarkdownReport(
      result.analysis,
      aiResult,
      result.trustedSiteOrigin || null
    );
    return {
      ok: true,
      ai: aiResult,
      reportMarkdown,
      readinessScore: result.analysis.scoring.score,
      readinessLabel: result.analysis.scoring.readinessLabel,
    };
  } catch (err) {
    return formatError(err, 'Unable to generate release summary.');
  }
});

resolver.define('getIntegrationStatus', async ({ payload }) => {
  try {
    const projectKey = payload?.projectKey
      ? String(payload.projectKey).trim().toUpperCase()
      : null;

    let repoConfig = null;
    let canAdminProject = false;

    if (projectKey) {
      await assertCanBrowseProject(projectKey);
      repoConfig = await getProjectRepoConfig(projectKey);
      try {
        const perms = await checkUserProjectPermissions(projectKey, [
          'BROWSE_PROJECTS',
          'ADMINISTER_PROJECTS',
        ]);
        canAdminProject = Boolean(perms.ADMINISTER_PROJECTS);
      } catch {
        canAdminProject = false;
      }
    }

    return {
      ok: true,
      projectKey,
      repoConfig,
      canAdminProject,
      integrations: getBackendIntegrationFlags(),
    };
  } catch (err) {
    return formatError(err, 'Unable to load integration status.');
  }
});

resolver.define('saveGithubRepoConfig', async ({ payload, context }) => {
  try {
    const projectKey = String(payload?.projectKey || '').trim().toUpperCase();
    if (!projectKey) {
      throw new Error('Select a Jira project before saving repository settings.');
    }

    // Only project admins may update tenant-wide project↔repo mapping in Forge KVS
    await assertCanAdminProject(projectKey);

    const saved = await setProjectRepoConfig(
      projectKey,
      payload?.repo ?? '',
      context?.accountId || null
    );
    return {
      ok: true,
      repoConfig: saved,
      message: saved
        ? `Mapped ${projectKey} to GitHub repository ${saved.repo}.`
        : `Cleared GitHub repository mapping for ${projectKey}.`,
    };
  } catch (err) {
    return formatError(err, 'Unable to save GitHub repository mapping.');
  }
});

resolver.define('testGithubConnection', async ({ payload }) => {
  try {
    // H-1: projectKey is mandatory and permissions are checked server-side
    // BEFORE reading KVS config or making any outbound GitHub request.
    const projectKey = String(payload?.projectKey || '').trim().toUpperCase();
    if (!projectKey) {
      return {
        ok: false,
        code: 'INVALID_PROJECT_KEY',
        error: 'A valid Jira project key is required to test a GitHub connection.',
      };
    }

    const permissions = await checkUserProjectPermissions(projectKey, [
      'BROWSE_PROJECTS',
      'ADMINISTER_PROJECTS',
    ]);
    if (!permissions.BROWSE_PROJECTS) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        error: `You do not have Browse Projects permission for ${projectKey}.`,
      };
    }

    const saved = await getProjectRepoConfig(projectKey);
    const auth = authorizeGithubRepoTest({
      projectKey,
      requestedRepo: payload?.repo,
      savedRepo: saved?.repo || null,
      permissions,
    });

    if (!auth.allowed) {
      return {
        ok: false,
        code: auth.code,
        error: auth.error,
      };
    }

    const result = await testGithubConnection(auth.repo);
    return { ok: true, result };
  } catch (err) {
    return formatError(err, 'Unable to test GitHub connection.');
  }
});

export const handler = resolver.getDefinitions();
