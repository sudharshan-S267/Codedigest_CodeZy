/**
 * CodeZy — Release Intelligence Issue Panel (`jira:issuePanel`).
 *
 * Focused, issue-specific intelligence sharing the same design language and
 * display helpers as the global dashboard (without duplicating the dashboard):
 * - Tracked release association & parent release readiness verdict
 * - Explicit non-code / QA labels visible on this issue
 * - Dependencies & blockers from real Jira `issuelinks`
 * - Linked GitHub PRs with match strength, sources, PR/review/CI state
 * - Confirmed/potential risks vs. missing/unverified evidence (0 penalty)
 * - Graceful client-side Jira fallback before manifest upgrades are deployed
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  Heading,
  Inline,
  Link,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tag,
  TagGroup,
  Text,
  xcss,
} from '@forge/react';
import { invoke, requestJira, view } from '@forge/bridge';
import { GITHUB_STATUS } from '../../core/constants.js';
import { normalizeIssue, parseJiraErrorResponse } from '../../core/jira-normalizer.js';
import { buildIssuePanelAnalysis } from '../../core/risk-engine.js';
import {
  formatDateTime,
  getCertaintyAppearance,
  getCiAppearance,
  getCiLabel,
  getGithubBadgeAppearance,
  getGithubShortLabel,
  getIssueLabelFlags,
  getMatchStrengthAppearance,
  getMatchStrengthLabel,
  getPrIssueMatchMeta,
  getPrStateAppearance,
  getPrStateLabel,
  getReadinessAppearance,
  getReviewAppearance,
  getReviewLabel,
  getSeverityAppearance,
} from '../services/display-helpers.js';

const panelSectionStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
});

const prItemBoxStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.100',
  backgroundColor: 'elevation.surface.sunken',
});

const App = () => {
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [data, setData] = useState(null);

  const loadIssueIntelligence = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    setError('');
    setNotice('');

    try {
      const ctx = await view.getContext();
      const issueKey = ctx?.extension?.issue?.key || '';
      const siteUrl = ctx?.siteUrl || null;

      if (!issueKey) {
        throw new Error('Could not determine the current Jira issue key.');
      }

      try {
        const res = await invoke('getIssueReleaseIntelligence', { issueKey, siteUrl });
        if (res?.ok && res.data) {
          if (!mountedRef.current) return;
          setData(res.data);
          return;
        }
        if (res && res.ok === false && res.code === 'FORBIDDEN') {
          throw new Error(res.error || 'Permission denied.');
        }
        throw new Error(res?.error || 'BACKEND_UNAVAILABLE');
      } catch (backendErr) {
        if (backendErr.message && backendErr.message.includes('Permission denied')) {
          throw backendErr;
        }

        // Graceful fallback: live Jira issue checks directly via requestJira
        const response = await requestJira(
          `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,status,priority,assignee,issuetype,duedate,issuelinks,fixVersions,labels,updated,project`
        );
        if (!response.ok) {
          throw new Error(await parseJiraErrorResponse(response));
        }

        const issue = normalizeIssue(await response.json(), siteUrl);
        const fallback = buildIssuePanelAnalysis({
          issue,
          releaseAnalyses: [],
          github: {
            status: GITHUB_STATUS.NOT_CONFIGURED,
            message: 'Deploy the updated manifest to enable GitHub PR and CI checks in this panel.',
            repo: null,
            pullRequests: [],
            matchedByIssue: {},
            totalRepoPrsScanned: 0,
          },
        });

        if (!mountedRef.current) return;
        setData(fallback);
        setNotice(
          'Showing live Jira-only checks. Redeploy to enable verified GitHub PR and CI status here.'
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err.message || 'Unable to load release intelligence for this issue.');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadIssueIntelligence();
    return () => {
      mountedRef.current = false;
    };
  }, [loadIssueIntelligence]);

  if (loading) {
    return (
      <Box padding="space.100">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Checking release readiness for this issue...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title="CodeZy Error">
        <Text>{error}</Text>
        <Button onClick={loadIssueIntelligence}>Retry</Button>
      </SectionMessage>
    );
  }

  if (!data || !data.issue) {
    return <Text>No issue data available.</Text>;
  }

  const {
    issue,
    isTrackedInRelease,
    releases = [],
    linkedPrs = [],
    githubStatus,
    risks = [],
    unknowns = [],
    recommendations = [],
    analyzedAt,
  } = data;

  const blockedBy = issue.dependencies?.blockedBy || [];
  const blocks = issue.dependencies?.blocks || [];
  const labelFlags = getIssueLabelFlags(issue);
  const hasAnyLabelFlag =
    labelFlags.exemptionLabels.length > 0 ||
    labelFlags.signoffLabels.length > 0 ||
    labelFlags.approvalLabels.length > 0;
  const bugExemptionDenied = unknowns.some(
    (u) => u.ruleId === 'UNKNOWN_BUG_EXEMPTION_UNAPPROVED'
  );

  return (
    <Box padding="space.100">
      <Stack space="space.150">
        {/* Header */}
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">CodeZy Release Intelligence</Heading>
            <Lozenge appearance={isTrackedInRelease ? 'inprogress' : 'default'}>
              {isTrackedInRelease ? 'Tracked release' : 'No release'}
            </Lozenge>
          </Inline>
          <Button appearance="subtle" onClick={loadIssueIntelligence} isDisabled={loading}>
            Refresh
          </Button>
        </Inline>

        {notice && (
          <SectionMessage appearance="information">
            <Text>{notice}</Text>
          </SectionMessage>
        )}

        {/* Release Association */}
        <Box xcss={panelSectionStyle}>
          <Stack space="space.075">
            <Text weight="bold">Release Association</Text>
            {releases.length === 0 ? (
              <Text>This issue is not assigned to any Jira fixVersion/release.</Text>
            ) : (
              <List type="unordered">
                {releases.map((rel) => (
                  <ListItem key={rel.id}>
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Text weight="bold">{rel.name}</Text>
                      <Lozenge
                        appearance={
                          rel.status === 'released'
                            ? 'success'
                            : rel.status === 'archived'
                              ? 'default'
                              : 'inprogress'
                        }
                      >
                        {rel.status}
                      </Lozenge>
                      {rel.releaseReadinessLabel && (
                        <Lozenge appearance={getReadinessAppearance(rel.releaseReadinessLabel)}>
                          {rel.releaseReadinessLabel}
                          {rel.releaseReadinessScore !== null && rel.releaseReadinessScore !== undefined
                            ? ` (${rel.releaseReadinessScore}/100)`
                            : ''}
                        </Lozenge>
                      )}
                      {rel.releaseDate && <Text>Due {rel.releaseDate}</Text>}
                    </Inline>
                  </ListItem>
                ))}
              </List>
            )}
            {hasAnyLabelFlag && (
              <Stack space="space.050">
                <TagGroup>
                  {labelFlags.exemptionLabels.map((label) => (
                    <Tag key={`ex-${label}`} text={`Non-code: ${label}`} color="greyLight" />
                  ))}
                  {labelFlags.signoffLabels.map((label) => (
                    <Tag key={`qa-${label}`} text={`Sign-off: ${label}`} color="greenLight" />
                  ))}
                  {labelFlags.approvalLabels.map((label) => (
                    <Tag key={`ap-${label}`} text={`Approval: ${label}`} color="blueLight" />
                  ))}
                </TagGroup>
                {bugExemptionDenied && (
                  <Text>
                    Bug non-code label requires explicit approval before PR requirements are exempted.
                  </Text>
                )}
              </Stack>
            )}
          </Stack>
        </Box>

        {/* Dependencies & Blockers */}
        <Box xcss={panelSectionStyle}>
          <Stack space="space.075">
            <Text weight="bold">Dependencies & Blockers</Text>
            {blockedBy.length === 0 && blocks.length === 0 ? (
              <Text>No blocking Jira links detected.</Text>
            ) : (
              <List type="unordered">
                {blockedBy.map((dep) => (
                  <ListItem key={`in-${dep.key}`}>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text>
                        Blocked by{' '}
                        {dep.url ? (
                          <Link href={dep.url} openNewTab>
                            {dep.key}
                          </Link>
                        ) : (
                          dep.key
                        )}
                      </Text>
                      <Lozenge appearance={dep.isResolved ? 'success' : 'removed'}>
                        {dep.status}
                      </Lozenge>
                    </Inline>
                  </ListItem>
                ))}
                {blocks.map((dep) => (
                  <ListItem key={`out-${dep.key}`}>
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text>
                        Blocks{' '}
                        {dep.url ? (
                          <Link href={dep.url} openNewTab>
                            {dep.key}
                          </Link>
                        ) : (
                          dep.key
                        )}
                      </Text>
                      <Lozenge appearance={dep.isResolved ? 'success' : 'inprogress'}>
                        {dep.status}
                      </Lozenge>
                    </Inline>
                  </ListItem>
                ))}
              </List>
            )}
          </Stack>
        </Box>

        {/* GitHub Development Evidence */}
        <Box xcss={panelSectionStyle}>
          <Stack space="space.100">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Text weight="bold">GitHub Development Evidence</Text>
              <Lozenge appearance={getGithubBadgeAppearance(githubStatus?.status)}>
                {getGithubShortLabel(githubStatus?.status)}
              </Lozenge>
            </Inline>

            {!githubStatus?.available ? (
              <Text>{githubStatus?.message || 'GitHub is not connected for this project.'}</Text>
            ) : linkedPrs.length === 0 ? (
              <Text>No pull request matched issue key {issue.key}.</Text>
            ) : (
              <Stack space="space.100">
                {linkedPrs.map((pr) => {
                  const meta = getPrIssueMatchMeta(pr, issue.key);
                  const sourceText =
                    meta.sources.length > 0 ? meta.sources.join(', ') : meta.primarySource;
                  return (
                    <Box key={`pr-${pr.number}`} xcss={prItemBoxStyle}>
                      <Stack space="space.075">
                        <Inline space="space.075" alignBlock="center" shouldWrap>
                          <Text weight="bold">
                            {pr.url ? (
                              <Link href={pr.url} openNewTab>
                                PR #{pr.number}
                              </Link>
                            ) : (
                              `PR #${pr.number}`
                            )}{' '}
                            — {pr.title || 'Untitled PR'}
                          </Text>
                          <Lozenge appearance={getMatchStrengthAppearance(meta.strength)}>
                            {getMatchStrengthLabel(meta.strength)}
                          </Lozenge>
                        </Inline>

                        <Inline space="space.075" alignBlock="center" shouldWrap>
                          <Lozenge appearance={getPrStateAppearance(pr.state, pr.mergedAt)}>
                            {getPrStateLabel(pr)}
                          </Lozenge>
                          <Lozenge
                            appearance={getReviewAppearance(
                              pr.review?.partialError ? 'unknown' : pr.review?.status
                            )}
                          >
                            Review: {getReviewLabel(pr.review)}
                          </Lozenge>
                          <Lozenge
                            appearance={getCiAppearance(
                              pr.checks?.status,
                              pr.checks?.partialError
                            )}
                          >
                            CI: {getCiLabel(pr.checks)}
                          </Lozenge>
                        </Inline>

                        <Text>
                          Match source: <Code>{sourceText}</Code>
                          {meta.isFork ? ' · External fork' : ''}
                          {meta.negated ? ' · Negated/reverted context' : ''}
                        </Text>

                        {pr.checks?.failedNames?.length > 0 && (
                          <Text>Failed checks: {pr.checks.failedNames.join(', ')}</Text>
                        )}
                      </Stack>
                    </Box>
                  );
                })}
              </Stack>
            )}
          </Stack>
        </Box>

        {/* Issue-Specific Risks */}
        <Box xcss={panelSectionStyle}>
          <Stack space="space.075">
            <Text weight="bold">Issue Release Risks ({risks.length})</Text>
            {risks.length === 0 ? (
              <Text>
                No confirmed or potential release risks detected on this issue from available evidence.
              </Text>
            ) : (
              <List type="unordered">
                {risks.map((risk) => (
                  <ListItem key={risk.id}>
                    <Stack space="space.050">
                      <Inline space="space.050" alignBlock="center" shouldWrap>
                        <Lozenge appearance={getSeverityAppearance(risk.severity)}>
                          {risk.severity}
                        </Lozenge>
                        <Lozenge appearance={getCertaintyAppearance(risk.certainty)}>
                          {risk.certainty}
                        </Lozenge>
                        <Text weight="bold">{risk.title}</Text>
                      </Inline>
                      <Text>{risk.explanation}</Text>
                    </Stack>
                  </ListItem>
                ))}
              </List>
            )}
          </Stack>
        </Box>

        {/* Missing / Unverified Evidence */}
        {unknowns.length > 0 && (
          <Box xcss={panelSectionStyle}>
            <Stack space="space.075">
              <Text weight="bold">
                Missing / Unverified Evidence ({unknowns.length} · 0 penalty)
              </Text>
              <List type="unordered">
                {unknowns.map((item) => (
                  <ListItem key={item.id}>
                    <Stack space="space.050">
                      <Text weight="bold">{item.title}</Text>
                      <Text>{item.explanation}</Text>
                    </Stack>
                  </ListItem>
                ))}
              </List>
            </Stack>
          </Box>
        )}

        {/* Recommended Actions */}
        {recommendations.length > 0 && (
          <Box xcss={panelSectionStyle}>
            <Stack space="space.075">
              <Text weight="bold">Recommended Actions</Text>
              <List type="ordered">
                {recommendations.map((rec, idx) => (
                  <ListItem key={`rec-${idx}`}>
                    <Text>{rec}</Text>
                  </ListItem>
                ))}
              </List>
            </Stack>
          </Box>
        )}

        {analyzedAt && (
          <Text>Last checked: {formatDateTime(analyzedAt)}</Text>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(<App />);
