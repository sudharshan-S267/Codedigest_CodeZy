/**
 * Backend resolver for the CodeZy Jira Issue Panel (`jira:issuePanel`).
 *
 * Returns focused release intelligence for the currently viewed issue:
 * tracked release membership, dependencies/blockers, verified linked PRs,
 * issue-specific risks, and recommended actions.
 */

import Resolver from '@forge/resolver';
import { runIssueIntelligence } from '../services/analysis-service.js';

const resolver = new Resolver();

resolver.define('getIssueReleaseIntelligence', async ({ payload, context }) => {
  try {
    const issueKey =
      payload?.issueKey ||
      context?.extension?.issue?.key ||
      '';

    if (!issueKey) {
      throw new Error('Could not determine the current Jira issue key from context.');
    }

    // M-3: never trust frontend payload.siteUrl; use trusted Forge context only.
    const intelligence = await runIssueIntelligence({
      issueKey,
      contextSiteUrl: context?.siteUrl || null,
    });

    return {
      ok: true,
      data: intelligence,
    };
  } catch (err) {
    return {
      ok: false,
      code: err?.code || 'ERROR',
      error: err?.message || 'Unable to analyze this issue.',
    };
  }
});

export const handler = resolver.getDefinitions();
