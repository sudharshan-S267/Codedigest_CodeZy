/**
 * CodeZy — AI Release Sentinel (Jira Global Page)
 *
 * Enterprise release-intelligence dashboard built exclusively with supported
 * Atlassian Forge UI Kit components (`@forge/react`).
 *
 * STRICT PRINCIPLES:
 * - Zero raw HTML elements (<div>, <span>, <table>, <button>, etc.).
 * - Zero third-party UI libraries and zero deprecated `@forge/ui` imports.
 * - Zero fabricated Jira, GitHub, AI, or readiness metrics.
 * - Readiness Score (0–100) and Evidence confidence are always shown separately and
 *   read verbatim from backend deterministic analysis responses.
 * - Semantic colors: green = Ready/verified/success, yellow/orange = Needs Attention/
 *   partial/provisional, red = At Risk/confirmed blocker/failure, neutral =
 *   Insufficient Evidence/unknown/weak. Green is never used for incomplete evidence.
 * - Graceful fallback: if backend resolvers require a manifest upgrade that has
 *   not been deployed yet, live Jira release analysis still works via `requestJira`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  BarChart,
  Box,
  Button,
  ButtonGroup,
  Code,
  CodeBlock,
  DynamicTable,
  EmptyState,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressBar,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  Textfield,
  Toggle,
  xcss,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { GITHUB_STATUS, READINESS_LABELS } from '../../core/constants.js';
import { analyzeRelease } from '../../core/risk-engine.js';
import { buildDeterministicSummary, buildMarkdownReport } from '../../core/report-builder.js';
import {
  fetchAllProjectsClient,
  fetchProjectVersionsClient,
  fetchReleaseIssuesClient,
} from '../services/jira-release-service.js';
import {
  buildExemptionRows,
  describeEvidenceGap,
  formatCount,
  formatDateTime,
  formatPercent,
  formatVersionLabel,
  getCertaintyAppearance,
  getCiAppearance,
  getCiLabel,
  getEvidenceStatusAppearance,
  getEvidenceStatusLabel,
  getGithubBadgeAppearance,
  getGithubShortLabel,
  getMatchStrengthAppearance,
  getMatchStrengthLabel,
  getPrIssueMatchMeta,
  getPrStateAppearance,
  getPrStateLabel,
  getPriorityAppearance,
  getProgressRatio,
  getReadinessAppearance,
  getReadinessBannerAppearance,
  getReviewAppearance,
  getReviewLabel,
  getSeverityAppearance,
  getStatusAppearance,
  partitionPullRequestsForDisplay,
  resolveIssueUrlByKey,
  summarizeGithubReliability,
  isCurrentAnalysisResponse,
} from '../services/display-helpers.js';

// Restrained enterprise styling using Atlassian Design Tokens (UI Kit xcss compliant)
const pageStyle = xcss({
  padding: 'space.250',
});

const headerStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.200',
  backgroundColor: 'elevation.surface.raised',
});

const surfaceCardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.200',
  backgroundColor: 'elevation.surface',
});

const subtleStripStyle = xcss({
  paddingBlock: 'space.100',
  paddingInline: 'space.150',
  borderRadius: 'radius.small',
  backgroundColor: 'elevation.surface.sunken',
});

const selectorBoxStyle = xcss({
  minWidth: '240px',
  flexGrow: 1,
});

const kpiPrimaryCardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
  minWidth: '200px',
  flexGrow: 1,
});

const kpiMetricCardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
  minWidth: '165px',
  flexGrow: 1,
});

const completenessItemStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
  minWidth: '220px',
  flexGrow: 1,
});

const riskBucketCardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
  backgroundColor: 'elevation.surface',
  minWidth: '190px',
  flexGrow: 1,
});

const chartCardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.200',
  backgroundColor: 'elevation.surface',
  minWidth: '300px',
  flexGrow: 1,
});

const filterSelectBoxStyle = xcss({
  maxWidth: '280px',
});

const repoInputBoxStyle = xcss({
  maxWidth: '460px',
});

function getTagColorForStrength(strength) {
  if (strength === 'strong') return 'greenLight';
  if (strength === 'medium') return 'yellowLight';
  return 'greyLight';
}

function buildPrTableRows(prs, keyPrefix, showReasons = false) {
  return prs.map((pr) => {
    const linkedKeys = Array.isArray(pr.linkedIssueKeys) && pr.linkedIssueKeys.length > 0
      ? pr.linkedIssueKeys
      : Object.keys(pr.matchSources || pr.matchStrength || {});

    const reasonNotes = [];
    if (showReasons) {
      for (const issueKey of linkedKeys) {
        const meta = getPrIssueMatchMeta(pr, issueKey);
        if (meta.isFork) reasonNotes.push(`${issueKey}: external fork`);
        if (meta.negated) reasonNotes.push(`${issueKey}: negated/reverted context`);
        if (meta.authorAssociation && meta.authorAssociation !== 'UNKNOWN') {
          reasonNotes.push(`${issueKey}: author ${meta.authorAssociation}`);
        }
      }
    }

    return {
      key: `${keyPrefix}-${pr.number}`,
      cells: [
        {
          key: 'pr',
          content: pr.url ? (
            <Text weight="bold">
              <Link href={pr.url} openNewTab>
                #{pr.number}
              </Link>
            </Text>
          ) : (
            <Text weight="bold">#{pr.number}</Text>
          ),
        },
        {
          key: 'title',
          content: (
            <Stack space="space.050">
              <Text weight="bold">{pr.title || 'Untitled PR'}</Text>
              <Text>
                <Code>{pr.headRef || 'unknown'}</Code> → <Code>{pr.baseRef || 'unknown'}</Code>
              </Text>
              {reasonNotes.length > 0 && (
                <Text>{reasonNotes.join(' · ')}</Text>
              )}
            </Stack>
          ),
        },
        {
          key: 'linked',
          content: linkedKeys.length > 0 ? (
            <Stack space="space.050">
              {linkedKeys.map((issueKey) => {
                const meta = getPrIssueMatchMeta(pr, issueKey);
                const sourceText = meta.sources.length > 0 ? meta.sources.join(', ') : meta.primarySource;
                return (
                  <Inline key={`${keyPrefix}-${pr.number}-${issueKey}`} space="space.050" alignBlock="center" shouldWrap>
                    <Lozenge appearance={getMatchStrengthAppearance(meta.strength)}>
                      {getMatchStrengthLabel(meta.strength)}
                    </Lozenge>
                    <Tag
                      text={`${issueKey} (${sourceText})`}
                      color={getTagColorForStrength(meta.strength)}
                    />
                  </Inline>
                );
              })}
            </Stack>
          ) : (
            <Text>None</Text>
          ),
        },
        {
          key: 'state',
          content: (
            <Lozenge appearance={getPrStateAppearance(pr.state, pr.mergedAt)}>
              {getPrStateLabel(pr)}
            </Lozenge>
          ),
        },
        {
          key: 'review',
          content: (
            <Stack space="space.050">
              <Lozenge appearance={getReviewAppearance(pr.review?.partialError ? 'unknown' : pr.review?.status)}>
                {getReviewLabel(pr.review)}
              </Lozenge>
              {typeof pr.review?.totalReviews === 'number' && !pr.review?.partialError && (
                <Text>{pr.review.totalReviews} review(s)</Text>
              )}
            </Stack>
          ),
        },
        {
          key: 'checks',
          content: (
            <Stack space="space.050">
              <Lozenge appearance={getCiAppearance(pr.checks?.status, pr.checks?.partialError)}>
                {getCiLabel(pr.checks)}
              </Lozenge>
              {pr.checks?.failedNames?.length > 0 && (
                <Text>Failed: {pr.checks.failedNames.join(', ')}</Text>
              )}
              {pr.checks?.partialError && pr.checks?.unavailableSources?.length > 0 && (
                <Text>Unavailable: {pr.checks.unavailableSources.join(', ')}</Text>
              )}
            </Stack>
          ),
        },
        {
          key: 'author',
          content: <Text>{pr.author || 'Unknown'}</Text>,
        },
      ],
    };
  });
}

const App = () => {
  const mountedRef = useRef(true);
  const analysisRequestSeqRef = useRef(0);
  const analysisTargetInFlightRef = useRef(null);
  const aiInFlightRef = useRef(false);

  // Site context (for client-side Jira fallback browse URLs only)
  const [siteUrl, setSiteUrl] = useState(null);
  const [trustedSiteOrigin, setTrustedSiteOrigin] = useState(null);

  // Projects state
  const [projectsData, setProjectsData] = useState([]);
  const [selectedProjectOption, setSelectedProjectOption] = useState(null);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState('');
  const [projectsTruncated, setProjectsTruncated] = useState(false);

  // Versions (releases) state
  const [versionsData, setVersionsData] = useState([]);
  const [showArchivedVersions, setShowArchivedVersions] = useState(false);
  const [selectedVersionOption, setSelectedVersionOption] = useState(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState('');
  const [versionsTruncated, setVersionsTruncated] = useState(false);

  // Analysis state
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [analysisNotice, setAnalysisNotice] = useState('');
  const [analysis, setAnalysis] = useState(null);
  const [issues, setIssues] = useState([]);
  const [githubPrs, setGithubPrs] = useState([]);
  const [issuesTruncated, setIssuesTruncated] = useState(false);
  const [deterministicSummary, setDeterministicSummary] = useState(null);

  // AI Summary & Report state
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState(null);
  const [aiError, setAiError] = useState('');
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [reportMarkdown, setReportMarkdown] = useState('');

  // Integration & GitHub config state
  const [integrationFlags, setIntegrationFlags] = useState({
    hasGithubToken: false,
    hasGeminiKey: false,
    geminiModel: 'gemini-2.5-flash',
  });
  const [repoConfig, setRepoConfig] = useState(null);
  const [canAdminProject, setCanAdminProject] = useState(false);
  const [repoInput, setRepoInput] = useState('');
  const [configSaving, setConfigSaving] = useState(false);
  const [configMessage, setConfigMessage] = useState(null);
  const [testingGithub, setTestingGithub] = useState(false);
  const [githubTestResult, setGithubTestResult] = useState(null);
  const [backendAvailable, setBackendAvailable] = useState(true);

  // Filters
  const [riskFilter, setRiskFilter] = useState({ label: 'All risks', value: 'all' });
  const [issueFilter, setIssueFilter] = useState({ label: 'All issues', value: 'all' });

  useEffect(() => {
    mountedRef.current = true;
    view
      .getContext()
      .then((ctx) => {
        if (mountedRef.current && ctx?.siteUrl) {
          setSiteUrl(ctx.siteUrl);
        }
      })
      .catch(() => {
        // Non-fatal: links omit absolute URLs when context lacks siteUrl.
      });

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const projectMap = useMemo(() => {
    const map = new Map();
    for (const proj of projectsData) {
      map.set(proj.key, proj);
    }
    return map;
  }, [projectsData]);

  const projectOptions = useMemo(
    () =>
      projectsData.map((p) => ({
        label: `${p.name} (${p.key})`,
        value: p.key,
      })),
    [projectsData]
  );

  const selectedProject = selectedProjectOption
    ? projectMap.get(selectedProjectOption.value) || null
    : null;

  const visibleVersions = useMemo(() => {
    const filtered = showArchivedVersions
      ? versionsData
      : versionsData.filter((v) => !v.archived);
    const order = { unreleased: 0, released: 1, archived: 2 };
    return [...filtered].sort((a, b) => {
      const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
  }, [versionsData, showArchivedVersions]);

  const versionOptions = useMemo(
    () =>
      visibleVersions.map((v) => ({
        label: formatVersionLabel(v),
        value: v.id,
      })),
    [visibleVersions]
  );

  const selectedVersion = useMemo(() => {
    if (!selectedVersionOption) return null;
    return versionsData.find((v) => v.id === selectedVersionOption.value) || null;
  }, [versionsData, selectedVersionOption]);

  const clearReleaseState = useCallback(() => {
    analysisRequestSeqRef.current += 1;
    analysisTargetInFlightRef.current = null;
    setSelectedVersionOption(null);
    setVersionsData([]);
    setVersionsError('');
    setVersionsTruncated(false);
    setAnalysis(null);
    setIssues([]);
    setGithubPrs([]);
    setIssuesTruncated(false);
    setTrustedSiteOrigin(null);
    setAnalysisError('');
    setAnalysisNotice('');
    setDeterministicSummary(null);
    setAiResult(null);
    setAiError('');
    setReportMarkdown('');
  }, []);

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true);
    setProjectsError('');
    try {
      const { projects, truncated } = await fetchAllProjectsClient();
      if (!mountedRef.current) return null;

      setProjectsData(projects);
      setProjectsTruncated(truncated);

      setSelectedProjectOption((prev) => {
        if (!prev) return null;
        const stillExists = projects.find((p) => p.key === prev.value);
        if (!stillExists) {
          clearReleaseState();
          return null;
        }
        return {
          label: `${stillExists.name} (${stillExists.key})`,
          value: stillExists.key,
        };
      });
      return { projects, ok: true };
    } catch (err) {
      if (!mountedRef.current) return null;
      setProjectsError(err.message || 'Unable to load Jira projects.');
      return { projects: [], ok: false };
    } finally {
      if (mountedRef.current) setProjectsLoading(false);
    }
  }, [clearReleaseState]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const loadIntegrationStatus = useCallback(async (projectKey) => {
    try {
      const res = await invoke('getIntegrationStatus', { projectKey });
      if (!mountedRef.current) return;
      if (res?.ok) {
        setBackendAvailable(true);
        setIntegrationFlags(
          res.integrations || {
            hasGithubToken: false,
            hasGeminiKey: false,
            geminiModel: 'gemini-2.5-flash',
          }
        );
        setRepoConfig(res.repoConfig || null);
        setRepoInput(res.repoConfig?.repo || '');
        setCanAdminProject(Boolean(res.canAdminProject));
      } else {
        setBackendAvailable(false);
      }
    } catch {
      if (!mountedRef.current) return;
      setBackendAvailable(false);
    }
  }, []);

  const loadVersions = useCallback(async (projectKey) => {
    if (!projectKey) return;
    setVersionsLoading(true);
    setVersionsError('');
    try {
      const { versions, truncated } = await fetchProjectVersionsClient(projectKey);
      if (!mountedRef.current) return;
      setVersionsData(versions);
      setVersionsTruncated(truncated);

      setSelectedVersionOption((prev) => {
        if (!prev) return null;
        const stillExists = versions.find((v) => v.id === prev.value);
        if (!stillExists) {
          setAnalysis(null);
          setIssues([]);
          setGithubPrs([]);
          setTrustedSiteOrigin(null);
          setDeterministicSummary(null);
          setAiResult(null);
          return null;
        }
        return { label: formatVersionLabel(stillExists), value: stillExists.id };
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setVersionsError(err.message || 'Unable to load project releases.');
    } finally {
      if (mountedRef.current) setVersionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedProject?.key) {
      setRepoConfig(null);
      setRepoInput('');
      setCanAdminProject(false);
      return;
    }
    setConfigMessage(null);
    setGithubTestResult(null);
    loadVersions(selectedProject.key);
    loadIntegrationStatus(selectedProject.key);
  }, [selectedProject?.key, loadVersions, loadIntegrationStatus]);

  // Run full release analysis with duplicate-request suppression and stale-response protection
  const runAnalysis = useCallback(
    async (project, version) => {
      if (!project || !version) return;
      const targetKey = `${project.key}:${version.id}`;
      if (analysisTargetInFlightRef.current === targetKey) {
        return;
      }

      const seq = analysisRequestSeqRef.current + 1;
      analysisRequestSeqRef.current = seq;
      analysisTargetInFlightRef.current = targetKey;

      setAnalysisLoading(true);
      setAnalysisError('');
      setAnalysisNotice('');
      setAiResult(null);
      setAiError('');

      try {
        const backendRes = await invoke('analyzeRelease', {
          projectKey: project.key,
          versionId: version.id,
          siteUrl,
        });

        if (!isCurrentAnalysisResponse({
          mounted: mountedRef.current,
          responseSeq: seq,
          latestSeq: analysisRequestSeqRef.current,
        })) return;

        if (backendRes?.ok && backendRes.analysis) {
          setBackendAvailable(true);
          setAnalysis(backendRes.analysis);
          setIssues(backendRes.issues || []);
          setGithubPrs(backendRes.githubPullRequests || []);
          setIssuesTruncated(Boolean(backendRes.issuesTruncated));
          setTrustedSiteOrigin(backendRes.trustedSiteOrigin || null);
          setRepoConfig(backendRes.repoConfig || null);
          if (backendRes.integrations) {
            setIntegrationFlags(backendRes.integrations);
          }
          setDeterministicSummary(
            backendRes.deterministicSummary || buildDeterministicSummary(backendRes.analysis)
          );
          return;
        }

        if (backendRes && backendRes.ok === false && backendRes.code === 'FORBIDDEN') {
          throw new Error(backendRes.error || 'Permission denied.');
        }

        throw new Error(backendRes?.error || 'BACKEND_UNAVAILABLE');
      } catch (backendErr) {
        if (!isCurrentAnalysisResponse({
          mounted: mountedRef.current,
          responseSeq: seq,
          latestSeq: analysisRequestSeqRef.current,
        })) return;

        if (backendErr.message && backendErr.message.includes('Permission denied')) {
          setAnalysisError(backendErr.message);
          return;
        }

        // Graceful fallback: live Jira-only analysis via requestJira + shared risk engine
        try {
          const { issues: jiraIssues, truncated } = await fetchReleaseIssuesClient(
            project.key,
            version.id,
            siteUrl
          );
          if (!isCurrentAnalysisResponse({
            mounted: mountedRef.current,
            responseSeq: seq,
            latestSeq: analysisRequestSeqRef.current,
          })) return;

          const fallbackGithub = {
            status: GITHUB_STATUS.NOT_CONFIGURED,
            message:
              'Backend GitHub/storage service is not active yet. Redeploy and restart the tunnel after manifest updates to enable GitHub PR/CI checks, KVS repo mappings, Gemini summaries, and Rovo Agent.',
            repo: null,
            pullRequests: [],
            matchedByIssue: {},
            totalRepoPrsScanned: 0,
          };

          const computed = analyzeRelease({
            project,
            version,
            issues: jiraIssues,
            github: fallbackGithub,
          });

          setBackendAvailable(false);
          setAnalysis(computed);
          setIssues(jiraIssues.map((i) => ({ ...i, linkedPrs: [] })));
          setGithubPrs([]);
          setIssuesTruncated(truncated);
          setTrustedSiteOrigin(null);
          setDeterministicSummary(buildDeterministicSummary(computed));
          setAnalysisNotice(
            'Running live Jira-only analysis. GitHub PR/CI checks, KVS settings, and Gemini summaries activate once the updated manifest is deployed and the tunnel is restarted.'
          );
        } catch (jiraErr) {
          if (!isCurrentAnalysisResponse({
            mounted: mountedRef.current,
            responseSeq: seq,
            latestSeq: analysisRequestSeqRef.current,
          })) return;
          setAnalysisError(jiraErr.message || 'Unable to analyze this Jira release.');
        }
      } finally {
        if (analysisRequestSeqRef.current === seq) {
          analysisTargetInFlightRef.current = null;
          if (mountedRef.current) setAnalysisLoading(false);
        }
      }
    },
    [siteUrl]
  );

  useEffect(() => {
    if (selectedProject && selectedVersion) {
      runAnalysis(selectedProject, selectedVersion);
    } else {
      analysisRequestSeqRef.current += 1;
      analysisTargetInFlightRef.current = null;
      setAnalysis(null);
      setIssues([]);
      setGithubPrs([]);
      setTrustedSiteOrigin(null);
      setDeterministicSummary(null);
    }
  }, [selectedProject?.key, selectedVersion?.id]);

  const handleRefreshAll = async () => {
    const refreshResult = await loadProjects();
    if (!refreshResult?.ok || !selectedProject?.key) return;
    const stillAccessible = refreshResult.projects.find((p) => p.key === selectedProject.key);
    if (!stillAccessible) return;

    await loadVersions(stillAccessible.key);
    await loadIntegrationStatus(stillAccessible.key);
    if (selectedVersion) {
      await runAnalysis(stillAccessible, selectedVersion);
    }
  };

  const handleGenerateAiSummary = async () => {
    if (!selectedProject || !selectedVersion || !analysis || aiInFlightRef.current) return;
    aiInFlightRef.current = true;
    setAiLoading(true);
    setAiError('');
    try {
      const res = await invoke('generateAiSummary', {
        projectKey: selectedProject.key,
        versionId: selectedVersion.id,
        siteUrl,
      });
      if (!mountedRef.current) return;
      if (res?.ok && res.ai) {
        setAiResult(res.ai);
        setReportMarkdown(
          res.reportMarkdown || buildMarkdownReport(analysis, res.ai, trustedSiteOrigin)
        );
      } else {
        setAiError(res?.error || 'Unable to invoke AI summary resolver.');
        setAiResult({
          status: 'unavailable',
          reason: res?.error || 'Backend AI resolver is unavailable. Showing deterministic summary.',
          summary: deterministicSummary || buildDeterministicSummary(analysis),
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setAiError(err.message || 'Unable to invoke AI summary resolver.');
      setAiResult({
        status: 'unavailable',
        reason: 'Backend AI resolver is unavailable. Showing deterministic summary.',
        summary: deterministicSummary || buildDeterministicSummary(analysis),
      });
    } finally {
      aiInFlightRef.current = false;
      if (mountedRef.current) setAiLoading(false);
    }
  };

  const handleOpenReport = () => {
    if (!analysis) return;
    setReportMarkdown(buildMarkdownReport(analysis, aiResult, trustedSiteOrigin));
    setIsReportModalOpen(true);
  };

  const handleSaveRepoConfig = async (clear = false) => {
    if (!selectedProject || configSaving) return;
    setConfigSaving(true);
    setConfigMessage(null);
    setGithubTestResult(null);
    try {
      const res = await invoke('saveGithubRepoConfig', {
        projectKey: selectedProject.key,
        repo: clear ? '' : repoInput,
      });
      if (!mountedRef.current) return;
      if (res?.ok) {
        setRepoConfig(res.repoConfig || null);
        if (clear) setRepoInput('');
        setConfigMessage({ appearance: 'success', text: res.message });
        if (selectedVersion) {
          runAnalysis(selectedProject, selectedVersion);
        }
      } else {
        setConfigMessage({
          appearance: 'error',
          text: res?.error || 'Unable to save GitHub repository mapping.',
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setConfigMessage({
        appearance: 'error',
        text: err.message || 'Unable to save GitHub repository mapping.',
      });
    } finally {
      if (mountedRef.current) setConfigSaving(false);
    }
  };

  const handleTestGithub = async () => {
    if (!selectedProject || testingGithub) return;
    setTestingGithub(true);
    setGithubTestResult(null);
    try {
      const res = await invoke('testGithubConnection', {
        projectKey: selectedProject.key,
        repo: repoInput,
      });
      if (!mountedRef.current) return;
      if (res?.ok && res.result) {
        setGithubTestResult(res.result);
      } else {
        setGithubTestResult({
          status: GITHUB_STATUS.ERROR,
          message: res?.error || 'Connection test failed.',
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setGithubTestResult({
        status: GITHUB_STATUS.ERROR,
        message: err.message || 'Connection test failed.',
      });
    } finally {
      if (mountedRef.current) setTestingGithub(false);
    }
  };

  // Derived read-only presentation views (never recalculating backend verdicts)
  const evidenceGapItems = useMemo(() => {
    const rawGaps = Array.isArray(analysis?.scoring?.evidenceGaps)
      ? analysis.scoring.evidenceGaps
      : [];
    return rawGaps.map((gap) => describeEvidenceGap(gap, analysis));
  }, [analysis]);

  const githubReliability = useMemo(
    () => (analysis ? summarizeGithubReliability(analysis) : null),
    [analysis]
  );

  const exemptionRows = useMemo(
    () => (analysis ? buildExemptionRows(analysis, issues) : []),
    [analysis, issues]
  );

  const exemptedKeySet = useMemo(
    () => new Set(analysis?.scoring?.exemptedIssueKeys || []),
    [analysis]
  );

  const prSections = useMemo(
    () => partitionPullRequestsForDisplay(githubPrs, analysis?.unverifiedPrEvidence || []),
    [githubPrs, analysis]
  );

  const confirmedBlockers = useMemo(
    () => (analysis?.risks || []).filter((r) => r.certainty === 'confirmed'),
    [analysis]
  );

  const potentialRisks = useMemo(
    () => (analysis?.risks || []).filter((r) => r.certainty === 'potential'),
    [analysis]
  );

  const confirmedCriticalCount = useMemo(
    () =>
      (analysis?.risks || []).filter(
        (r) => r.certainty === 'confirmed' && r.severity === 'critical'
      ).length,
    [analysis]
  );

  const displayedRisks = useMemo(() => {
    if (!analysis) return [];
    const val = riskFilter?.value || 'all';
    if (val === 'unknown') return analysis.unknowns || [];
    if (val === 'confirmed') return confirmedBlockers;
    if (val === 'potential') return potentialRisks;
    if (val === 'all') return analysis.risks || [];
    return (analysis.risks || []).filter((r) => r.severity === val);
  }, [analysis, riskFilter, confirmedBlockers, potentialRisks]);

  const displayedIssues = useMemo(() => {
    const val = issueFilter?.value || 'all';
    if (val === 'unresolved') return issues.filter((i) => !i.isResolved);
    if (val === 'done') return issues.filter((i) => i.isResolved);
    if (val === 'blocked') {
      return issues.filter((i) =>
        (i.dependencies?.blockedBy || []).some((d) => !d.isResolved)
      );
    }
    if (val === 'unassigned') return issues.filter((i) => !i.assignee && !i.isResolved);
    if (val === 'exempted') return issues.filter((i) => exemptedKeySet.has(i.key));
    return issues;
  }, [issues, issueFilter, exemptedKeySet]);

  const riskChartData = useMemo(() => {
    if (!analysis) return [];
    return [
      { severity: 'Critical', count: analysis.riskCounts.critical },
      { severity: 'High', count: analysis.riskCounts.high },
      { severity: 'Medium', count: analysis.riskCounts.medium },
      { severity: 'Low', count: analysis.riskCounts.low },
      { severity: 'Unknown', count: analysis.riskCounts.unknown },
    ];
  }, [analysis]);

  const issueStatusChartData = useMemo(() => {
    if (!analysis) return [];
    return [
      { bucket: 'Done', count: analysis.stats.resolvedIssues },
      { bucket: 'Open Critical', count: analysis.stats.unresolvedCriticalCount },
      { bucket: 'Open High', count: analysis.stats.unresolvedHighCount },
      { bucket: 'Open Standard', count: analysis.stats.unresolvedStandardCount },
    ];
  }, [analysis]);

  // DynamicTable headers & rows
  const evidenceGapHead = {
    cells: [
      { key: 'category', content: 'Category' },
      { key: 'state', content: 'Status' },
      { key: 'reason', content: 'Reason' },
      { key: 'action', content: 'Recommended Action' },
      { key: 'issues', content: 'Related Issues' },
    ],
  };

  const evidenceGapRows = useMemo(
    () =>
      evidenceGapItems.map((gap) => ({
        key: gap.code,
        cells: [
          {
            key: 'category',
            content: (
              <Stack space="space.050">
                <Text weight="bold">{gap.category}</Text>
                <Text>Source: {gap.evidenceSource}</Text>
              </Stack>
            ),
          },
          {
            key: 'state',
            content: <Lozenge appearance={gap.stateAppearance}>{gap.state}</Lozenge>,
          },
          { key: 'reason', content: <Text>{gap.message}</Text> },
          { key: 'action', content: <Text>{gap.recommendedAction}</Text> },
          {
            key: 'issues',
            content: gap.relatedIssueKeys.length > 0 ? (
              <Inline space="space.075" alignBlock="center" shouldWrap>
                {gap.relatedIssueKeys.slice(0, 8).map((key) => {
                  const issueUrl = resolveIssueUrlByKey(key, issues);
                  return issueUrl ? (
                    <Text key={`${gap.code}-${key}`} weight="bold">
                      <Link href={issueUrl} openNewTab>
                        {key}
                      </Link>
                    </Text>
                  ) : (
                    <Text key={`${gap.code}-${key}`}>{key}</Text>
                  );
                })}
                {gap.relatedIssueKeys.length > 8 && (
                  <Text>+{gap.relatedIssueKeys.length - 8} more</Text>
                )}
              </Inline>
            ) : (
              <Text>Release-level</Text>
            ),
          },
        ],
      })),
    [evidenceGapItems, issues]
  );

  const exemptionHead = {
    cells: [
      { key: 'key', content: 'Issue' },
      { key: 'type', content: 'Type' },
      { key: 'status', content: 'Status' },
      { key: 'labels', content: 'Exemption Label(s)' },
      { key: 'signoff', content: 'Approval / Sign-Off' },
    ],
  };

  const exemptionTableRows = useMemo(
    () =>
      exemptionRows.map((row) => ({
        key: `exempt-${row.key}`,
        cells: [
          {
            key: 'key',
            content: row.url ? (
              <Text weight="bold">
                <Link href={row.url} openNewTab>
                  {row.key}
                </Link>
              </Text>
            ) : (
              <Text weight="bold">{row.key}</Text>
            ),
          },
          { key: 'type', content: <Text>{row.issueType}</Text> },
          {
            key: 'status',
            content: (
              <Lozenge appearance={getStatusAppearance(row.statusCategory)}>
                {row.status}
              </Lozenge>
            ),
          },
          {
            key: 'labels',
            content: row.exemptionLabels.length > 0 ? (
              <TagGroup>
                {row.exemptionLabels.map((label) => (
                  <Tag key={`${row.key}-ex-${label}`} text={label} color="greyLight" />
                ))}
              </TagGroup>
            ) : (
              <Text>Not available</Text>
            ),
          },
          {
            key: 'signoff',
            content: row.signoffLabels.length > 0 ? (
              <Inline space="space.050" alignBlock="center" shouldWrap>
                <Lozenge appearance={row.isBug && !row.hasBugApproval ? 'moved' : 'success'}>
                  {row.isBug ? 'Approved Bug exemption' : 'Sign-off present'}
                </Lozenge>
                <TagGroup>
                  {row.signoffLabels.map((label) => (
                    <Tag key={`${row.key}-qa-${label}`} text={label} color="greenLight" />
                  ))}
                </TagGroup>
              </Inline>
            ) : (
              <Lozenge appearance="default">No sign-off label</Lozenge>
            ),
          },
        ],
      })),
    [exemptionRows]
  );

  const breakdownHead = {
    cells: [
      { key: 'rule', content: 'Rule / Factor' },
      { key: 'certainty', content: 'Certainty' },
      { key: 'calc', content: 'Calculation' },
      { key: 'impact', content: 'Points Impact' },
    ],
  };

  const breakdownRows = useMemo(() => {
    if (!analysis?.scoring?.breakdown) return [];
    return analysis.scoring.breakdown.map((b) => {
      const capText =
        b.cap != null && b.rawImpact > b.cap ? ` (capped at -${b.cap})` : '';
      return {
        key: b.ruleId,
        cells: [
          { key: 'rule', content: <Text>{b.label}</Text> },
          {
            key: 'certainty',
            content: (
              <Lozenge appearance={getCertaintyAppearance(b.certainty)}>
                {b.certainty}
              </Lozenge>
            ),
          },
          {
            key: 'calc',
            content: (
              <Text>
                {b.count} × -{b.unitPenalty}
                {capText}
              </Text>
            ),
          },
          {
            key: 'impact',
            content: <Text weight="bold">-{b.appliedImpact}</Text>,
          },
        ],
      };
    });
  }, [analysis]);

  const riskHead = {
    cells: [
      { key: 'severity', content: 'Severity' },
      { key: 'certainty', content: 'Type' },
      { key: 'risk', content: 'Risk & Explanation' },
      { key: 'evidence', content: 'Supporting Evidence' },
      { key: 'item', content: 'Related Item' },
      { key: 'action', content: 'Recommended Action' },
      { key: 'impact', content: 'Score' },
    ],
  };

  const riskRows = useMemo(
    () =>
      displayedRisks.map((risk) => ({
        key: risk.id,
        cells: [
          {
            key: 'severity',
            content: (
              <Lozenge appearance={getSeverityAppearance(risk.severity)}>
                {risk.severity}
              </Lozenge>
            ),
          },
          {
            key: 'certainty',
            content: (
              <Lozenge appearance={getCertaintyAppearance(risk.certainty)}>
                {risk.certainty}
              </Lozenge>
            ),
          },
          {
            key: 'risk',
            content: (
              <Stack space="space.050">
                <Text weight="bold">{risk.title}</Text>
                <Text>{risk.explanation}</Text>
              </Stack>
            ),
          },
          {
            key: 'evidence',
            content: (
              <List type="unordered">
                {(risk.evidence || []).map((ev, idx) => (
                  <ListItem key={`${risk.id}-ev-${idx}`}>
                    <Text>{ev}</Text>
                  </ListItem>
                ))}
              </List>
            ),
          },
          {
            key: 'item',
            content: risk.relatedItem?.url ? (
              <Text>
                <Link href={risk.relatedItem.url} openNewTab>
                  {risk.relatedItem.key}
                </Link>
              </Text>
            ) : (
              <Text>{risk.relatedItem?.key || 'Release'}</Text>
            ),
          },
          {
            key: 'action',
            content: <Text>{risk.recommendedAction}</Text>,
          },
          {
            key: 'impact',
            content: (
              <Text weight="bold">
                {risk.scoreImpact === 0 ? '0' : String(risk.scoreImpact)}
              </Text>
            ),
          },
        ],
      })),
    [displayedRisks]
  );

  const issueHead = {
    cells: [
      { key: 'key', content: 'Key', isSortable: true },
      { key: 'summary', content: 'Summary' },
      { key: 'type', content: 'Type' },
      { key: 'status', content: 'Status', isSortable: true },
      { key: 'priority', content: 'Priority', isSortable: true },
      { key: 'assignee', content: 'Assignee' },
      { key: 'dueDate', content: 'Due Date' },
      { key: 'blockers', content: 'Blockers' },
      { key: 'prs', content: 'Linked PRs' },
    ],
  };

  const issueRows = useMemo(
    () =>
      displayedIssues.map((issue) => {
        const activeBlockers = (issue.dependencies?.blockedBy || []).filter(
          (d) => !d.isResolved
        );
        const linkedPrs = issue.linkedPrs || [];
        const isExempted = exemptedKeySet.has(issue.key);

        return {
          key: issue.key,
          cells: [
            {
              key: 'key',
              content: issue.url ? (
                <Text weight="bold">
                  <Link href={issue.url} openNewTab>
                    {issue.key}
                  </Link>
                </Text>
              ) : (
                <Text weight="bold">{issue.key}</Text>
              ),
            },
            {
              key: 'summary',
              content: (
                <Stack space="space.050">
                  <Text>{issue.summary}</Text>
                  {isExempted && (
                    <Lozenge appearance="default">Exempted non-code</Lozenge>
                  )}
                </Stack>
              ),
            },
            { key: 'type', content: <Text>{issue.issueType}</Text> },
            {
              key: 'status',
              content: (
                <Lozenge appearance={getStatusAppearance(issue.statusCategory)}>
                  {issue.status}
                </Lozenge>
              ),
            },
            {
              key: 'priority',
              content: (
                <Lozenge appearance={getPriorityAppearance(issue.priority)}>
                  {issue.priority}
                </Lozenge>
              ),
            },
            {
              key: 'assignee',
              content: <Text>{issue.assignee || 'Unassigned'}</Text>,
            },
            {
              key: 'dueDate',
              content: <Text>{issue.dueDate || 'Not set'}</Text>,
            },
            {
              key: 'blockers',
              content:
                activeBlockers.length > 0 ? (
                  <TagGroup>
                    {activeBlockers.map((b) => (
                      <Tag
                        key={`${issue.key}-${b.key}`}
                        text={`${b.key} (${b.status})`}
                        color="redLight"
                      />
                    ))}
                  </TagGroup>
                ) : (
                  <Text>None</Text>
                ),
            },
            {
              key: 'prs',
              content: !analysis?.devActivity?.available ? (
                <Text>Not connected</Text>
              ) : linkedPrs.length > 0 ? (
                <Stack space="space.050">
                  {linkedPrs.map((pr) => {
                    const meta = getPrIssueMatchMeta(pr, issue.key);
                    return (
                      <Inline key={`${issue.key}-pr-${pr.number}`} space="space.050" alignBlock="center">
                        <Text>
                          {pr.url ? (
                            <Link href={pr.url} openNewTab>
                              #{pr.number}
                            </Link>
                          ) : (
                            `#${pr.number}`
                          )}
                        </Text>
                        <Lozenge appearance={getMatchStrengthAppearance(meta.strength)}>
                          {meta.strength || 'unverified'}
                        </Lozenge>
                      </Inline>
                    );
                  })}
                </Stack>
              ) : isExempted ? (
                <Text>Exempted</Text>
              ) : (
                <Text>No match</Text>
              ),
            },
          ],
        };
      }),
    [displayedIssues, analysis, exemptedKeySet]
  );

  const prHead = {
    cells: [
      { key: 'pr', content: 'PR' },
      { key: 'title', content: 'Title & Branch' },
      { key: 'linked', content: 'Jira Issue, Strength & Source' },
      { key: 'state', content: 'State' },
      { key: 'review', content: 'Review' },
      { key: 'checks', content: 'CI Checks' },
      { key: 'author', content: 'Author' },
    ],
  };

  const verifiedPrRows = useMemo(
    () => buildPrTableRows(prSections.verifiedPrs, 'strong', false),
    [prSections.verifiedPrs]
  );
  const provisionalPrRows = useMemo(
    () => buildPrTableRows(prSections.provisionalPrs, 'medium', true),
    [prSections.provisionalPrs]
  );
  const weakPrRows = useMemo(
    () => buildPrTableRows(prSections.weakPrs, 'weak', true),
    [prSections.weakPrs]
  );
  const closedPrRows = useMemo(
    () => buildPrTableRows(prSections.closedUnmergedPrs, 'closed', false),
    [prSections.closedUnmergedPrs]
  );

  const unverifiedFailureHead = {
    cells: [
      { key: 'pr', content: 'PR' },
      { key: 'issues', content: 'Associated Jira Keys' },
      { key: 'strength', content: 'Match Strength & Reason' },
      { key: 'review', content: 'Reported Review' },
      { key: 'ci', content: 'Reported CI' },
    ],
  };

  const unverifiedFailureRows = useMemo(
    () =>
      prSections.unverifiedObservedFailures.map((item) => ({
        key: `unv-fail-${item.number}`,
        cells: [
          {
            key: 'pr',
            content: item.url ? (
              <Text weight="bold">
                <Link href={item.url} openNewTab>
                  #{item.number}
                </Link>
              </Text>
            ) : (
              <Text weight="bold">#{item.number}</Text>
            ),
          },
          {
            key: 'issues',
            content: (
              <TagGroup>
                {(item.issueKeys || []).map((key) => (
                  <Tag key={`unv-${item.number}-${key}`} text={key} color="greyLight" />
                ))}
              </TagGroup>
            ),
          },
          {
            key: 'strength',
            content: (
              <Stack space="space.050">
                <Lozenge appearance={getMatchStrengthAppearance(item.highestStrength)}>
                  {getMatchStrengthLabel(item.highestStrength)}
                </Lozenge>
                <Text>{(item.reasons || []).join(', ') || 'Unverified association'}</Text>
              </Stack>
            ),
          },
          {
            key: 'review',
            content: (
              <Lozenge appearance={getReviewAppearance(item.reviewStatus)}>
                {item.reviewStatus || 'unknown'}
              </Lozenge>
            ),
          },
          {
            key: 'ci',
            content: (
              <Lozenge appearance={getCiAppearance(item.ciStatus, false)}>
                {item.ciStatus || 'unknown'}
              </Lozenge>
            ),
          },
        ],
      })),
    [prSections.unverifiedObservedFailures]
  );

  const activeSummary = aiResult?.summary || deterministicSummary;
  const headerGithubStatus =
    analysis?.devActivity?.status ||
    (repoConfig?.repo
      ? integrationFlags.hasGithubToken
        ? GITHUB_STATUS.CONNECTED
        : GITHUB_STATUS.PUBLIC_ONLY
      : GITHUB_STATUS.NOT_CONFIGURED);

  const codePrCoverageValue =
    analysis?.scoring && typeof analysis.scoring.codePrCoverage === 'number'
      ? analysis.scoring.codePrCoverage
      : null;
  const requiredCodePrCoverageValue =
    analysis?.scoring && typeof analysis.scoring.requiredCodePrCoverage === 'number'
      ? analysis.scoring.requiredCodePrCoverage
      : null;
  const testCoverageValue =
    analysis?.scoring && typeof analysis.scoring.testCoverage === 'number'
      ? analysis.scoring.testCoverage
      : null;
  const jiraCoverageValue = analysis
    ? analysis.stats.totalIssues > 0
      ? 100
      : 0
    : null;

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.250">
        {/* A. Compact Enterprise Header */}
        <Box xcss={headerStyle}>
          <Stack space="space.150">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Heading size="large">CodeZy</Heading>
                  <Lozenge appearance="default">AI Release Sentinel</Lozenge>
                </Inline>
                <Text>Know what's at risk before you release.</Text>
              </Stack>

              <ButtonGroup label="Release actions">
                <LoadingButton
                  appearance="primary"
                  isLoading={analysisLoading}
                  isDisabled={!selectedProject || !selectedVersion || analysisLoading}
                  onClick={() => runAnalysis(selectedProject, selectedVersion)}
                >
                  Analyze Release
                </LoadingButton>
                <Button
                  appearance="default"
                  isDisabled={!analysis}
                  onClick={handleOpenReport}
                >
                  Generate Report
                </Button>
                <Button
                  appearance="subtle"
                  isDisabled={projectsLoading || analysisLoading}
                  onClick={handleRefreshAll}
                >
                  Refresh
                </Button>
              </ButtonGroup>
            </Inline>

            <Inline space="space.200" alignBlock="center" shouldWrap>
              <Inline space="space.050" alignBlock="center">
                <Text weight="bold">Project:</Text>
                <Text>
                  {selectedProject ? `${selectedProject.name} (${selectedProject.key})` : 'Not selected'}
                </Text>
              </Inline>
              <Inline space="space.050" alignBlock="center">
                <Text weight="bold">Jira:</Text>
                <Lozenge appearance={projectsError ? 'removed' : 'success'}>
                  {projectsError ? 'Error' : 'Connected'}
                </Lozenge>
              </Inline>
              <Inline space="space.050" alignBlock="center">
                <Text weight="bold">GitHub:</Text>
                <Lozenge appearance={getGithubBadgeAppearance(headerGithubStatus)}>
                  {getGithubShortLabel(headerGithubStatus)}
                </Lozenge>
              </Inline>
              <Inline space="space.050" alignBlock="center">
                <Text weight="bold">Gemini AI:</Text>
                <Lozenge appearance={integrationFlags.hasGeminiKey ? 'success' : 'default'}>
                  {integrationFlags.hasGeminiKey ? integrationFlags.geminiModel : 'Fallback only'}
                </Lozenge>
              </Inline>
              {analysis?.analyzedAt && (
                <Text>Analyzed: {formatDateTime(analysis.analyzedAt)}</Text>
              )}
            </Inline>
          </Stack>
        </Box>

        {/* Project & Release Control Bar */}
        <Box xcss={surfaceCardStyle}>
          <Stack space="space.150">
            <Inline space="space.250" alignBlock="start" shouldWrap>
              <Box xcss={selectorBoxStyle}>
                <Stack space="space.075">
                  <Label labelFor="codezy-project-select">Jira Project</Label>
                  {projectsLoading ? (
                    <Inline space="space.100" alignBlock="center">
                      <Spinner size="small" />
                      <Text>Loading accessible Jira projects...</Text>
                    </Inline>
                  ) : projectsError ? (
                    <SectionMessage appearance="error" title="Could not load projects">
                      <Text>{projectsError}</Text>
                      <Button onClick={loadProjects}>Retry</Button>
                    </SectionMessage>
                  ) : projectsData.length === 0 ? (
                    <SectionMessage appearance="warning" title="No accessible projects">
                      <Text>No accessible Jira projects were found for your account.</Text>
                    </SectionMessage>
                  ) : (
                    <Select
                      inputId="codezy-project-select"
                      options={projectOptions}
                      value={selectedProjectOption}
                      onChange={(option) => {
                        setSelectedProjectOption(option);
                        if (!option) clearReleaseState();
                      }}
                      placeholder="Choose a Jira project..."
                      isClearable
                      isSearchable
                    />
                  )}
                  {projectsTruncated && (
                    <HelperMessage>
                      Showing the first {projectsData.length} projects due to pagination cap.
                    </HelperMessage>
                  )}
                </Stack>
              </Box>

              <Box xcss={selectorBoxStyle}>
                <Stack space="space.075">
                  <Label labelFor="codezy-release-select">Release / Version</Label>
                  {!selectedProject ? (
                    <Text>Select a Jira project first to inspect its versions.</Text>
                  ) : versionsLoading ? (
                    <Inline space="space.100" alignBlock="center">
                      <Spinner size="small" />
                      <Text>Loading releases for {selectedProject.key}...</Text>
                    </Inline>
                  ) : versionsError ? (
                    <SectionMessage appearance="error" title="Could not load releases">
                      <Text>{versionsError}</Text>
                      <Button onClick={() => loadVersions(selectedProject.key)}>Retry</Button>
                    </SectionMessage>
                  ) : visibleVersions.length === 0 ? (
                    <SectionMessage appearance="warning" title="No releases found">
                      <Text>
                        {versionsData.length > 0
                          ? 'Only archived versions exist in this project. Enable "Show archived versions" to view them.'
                          : `Project ${selectedProject.key} has no Jira versions/releases configured yet.`}
                      </Text>
                    </SectionMessage>
                  ) : (
                    <Select
                      inputId="codezy-release-select"
                      options={versionOptions}
                      value={selectedVersionOption}
                      onChange={setSelectedVersionOption}
                      placeholder="Choose a release version..."
                      isClearable
                      isSearchable
                    />
                  )}
                  {selectedProject && (
                    <Inline space="space.100" alignBlock="center">
                      <Toggle
                        id="codezy-archived-toggle"
                        isChecked={showArchivedVersions}
                        onChange={() => setShowArchivedVersions((v) => !v)}
                      />
                      <Label labelFor="codezy-archived-toggle">Show archived versions</Label>
                    </Inline>
                  )}
                  {versionsTruncated && (
                    <HelperMessage>
                      Showing the first {versionsData.length} versions due to pagination cap.
                    </HelperMessage>
                  )}
                </Stack>
              </Box>
            </Inline>

            {selectedVersion && (
              <Box xcss={subtleStripStyle}>
                <Inline space="space.200" alignBlock="center" shouldWrap>
                  <Text weight="bold">{selectedVersion.name}</Text>
                  <Lozenge
                    appearance={
                      selectedVersion.status === 'released'
                        ? 'success'
                        : selectedVersion.status === 'archived'
                          ? 'default'
                          : 'inprogress'
                    }
                  >
                    {selectedVersion.status}
                  </Lozenge>
                  {selectedVersion.overdue && !selectedVersion.released && (
                    <Lozenge appearance="removed">Overdue</Lozenge>
                  )}
                  <Text>Target date: {selectedVersion.releaseDate || 'Not set'}</Text>
                  {selectedVersion.description && <Text>{selectedVersion.description}</Text>}
                </Inline>
              </Box>
            )}
          </Stack>
        </Box>

        {/* System Notices & Errors */}
        {analysisNotice && (
          <SectionMessage appearance="information" title="Live Jira-only mode">
            <Text>{analysisNotice}</Text>
          </SectionMessage>
        )}

        {issuesTruncated && (
          <SectionMessage appearance="warning" title="Issue list capped">
            <Text>
              Showing the first {issues.length} issues in this release to stay within Forge execution limits.
            </Text>
          </SectionMessage>
        )}

        {analysisError && (
          <SectionMessage appearance="error" title="Release analysis failed">
            <Text>{analysisError}</Text>
            {selectedProject && selectedVersion && (
              <Button onClick={() => runAnalysis(selectedProject, selectedVersion)}>Retry</Button>
            )}
          </SectionMessage>
        )}

        {/* Loading / Empty / Dashboard Content */}
        {analysisLoading ? (
          <Box xcss={surfaceCardStyle}>
            <Inline space="space.150" alignBlock="center">
              <Spinner size="medium" />
              <Text>
                Analyzing Jira issues, blocker dependencies, evidence completeness, and GitHub signals...
              </Text>
            </Inline>
          </Box>
        ) : !selectedProject || !selectedVersion ? (
          <Box xcss={surfaceCardStyle}>
            <EmptyState
              header={
                selectedProject
                  ? 'Select a release to begin analysis'
                  : 'Choose a Jira project to begin'
              }
              description="CodeZy analyzes real Jira issues, blocker links, and verified GitHub pull requests to report an explainable 0–100 Readiness Score separately from evidence confidence."
            />
          </Box>
        ) : analysis ? (
          <Stack space="space.250">
            {/* B. Release Readiness Overview — Readiness Score vs Evidence Confidence */}
            <Stack space="space.150">
              <SectionMessage
                appearance={getReadinessBannerAppearance(analysis.scoring.readinessLabel)}
                title={`Readiness: ${analysis.scoring.readinessLabel} — Readiness Score: ${
                  analysis.scoring.score === null ? 'N/A' : `${analysis.scoring.score}/100`
                } — Evidence Status: ${getEvidenceStatusLabel(analysis.scoring.evidenceStatus)}`}
              >
                <Stack space="space.075">
                  <Text>{analysis.scoring.readinessReason}</Text>
                  {(analysis.risks?.[0]?.recommendedAction || analysis.unknowns?.[0]?.recommendedAction) && (
                    <Text>
                      <Text weight="bold">Highest-priority action: </Text>
                      {analysis.risks?.[0]?.recommendedAction || analysis.unknowns?.[0]?.recommendedAction}
                    </Text>
                  )}
                </Stack>
              </SectionMessage>

              <Inline space="space.150" shouldWrap>
                <Box xcss={kpiPrimaryCardStyle}>
                  <Stack space="space.075">
                    <Text weight="bold">Readiness Score</Text>
                    <Heading size="large">
                      {analysis.scoring.score === null ? 'N/A' : `${analysis.scoring.score}/100`}
                    </Heading>
                    {analysis.scoring.score !== null && (
                      <ProgressBar
                        value={getProgressRatio(analysis.scoring.score)}
                        ariaLabel={`Readiness score ${analysis.scoring.score} out of 100`}
                        appearance={
                          analysis.scoring.readinessLabel === READINESS_LABELS.READY
                            ? 'success'
                            : 'default'
                        }
                      />
                    )}
                    <Text>
                      {analysis.scoring.cappedByCriticalBlocker
                        ? `Capped at ${analysis.scoring.criticalCapValue} (critical blocker)`
                        : 'Observed risks only (deterministic)'}
                    </Text>
                  </Stack>
                </Box>

                <Box xcss={kpiPrimaryCardStyle}>
                  <Stack space="space.075">
                    <Text weight="bold">Readiness Label</Text>
                    <Box>
                      <Lozenge appearance={getReadinessAppearance(analysis.scoring.readinessLabel)}>
                        {analysis.scoring.readinessLabel}
                      </Lozenge>
                    </Box>
                    <Text>
                      {analysis.scoring.readinessLabel === READINESS_LABELS.READY
                        ? 'No active blockers and evidence gate passed.'
                        : analysis.scoring.readinessLabel === READINESS_LABELS.AT_RISK
                          ? 'Confirmed blocker or score below threshold.'
                          : analysis.scoring.readinessLabel === READINESS_LABELS.NEEDS_ATTENTION
                            ? 'Active work or non-critical risks remain.'
                            : 'Score does not override missing evidence.'}
                    </Text>
                  </Stack>
                </Box>

                <Box xcss={kpiPrimaryCardStyle}>
                  <Stack space="space.075">
                    <Text weight="bold">Evidence Status</Text>
                    <Box>
                      <Lozenge appearance={getEvidenceStatusAppearance(analysis.scoring.evidenceStatus)}>
                        {getEvidenceStatusLabel(analysis.scoring.evidenceStatus)}
                      </Lozenge>
                    </Box>
                    <Text>
                      Overall coverage: {formatPercent(analysis.scoring.evidenceCoverage)} ·{' '}
                      {evidenceGapItems.length} gap(s)
                    </Text>
                  </Stack>
                </Box>
              </Inline>

              <Inline space="space.150" shouldWrap>
                <Box xcss={kpiMetricCardStyle}>
                  <Stack space="space.050">
                    <Text weight="bold">Unresolved Jira Issues</Text>
                    <Heading size="medium">
                      {formatCount(analysis.stats.unresolvedIssues)}
                    </Heading>
                    <Text>of {formatCount(analysis.stats.totalIssues)} total in release</Text>
                  </Stack>
                </Box>

                <Box xcss={kpiMetricCardStyle}>
                  <Stack space="space.050">
                    <Text weight="bold">Confirmed Critical Blockers</Text>
                    <Heading size="medium">{confirmedCriticalCount}</Heading>
                    <Text>
                      {formatCount(analysis.riskCounts.confirmed)} confirmed risk(s) total
                    </Text>
                  </Stack>
                </Box>

                <Box xcss={kpiMetricCardStyle}>
                  <Stack space="space.050">
                    <Text weight="bold">Verified Linked PRs</Text>
                    <Heading size="medium">
                      {analysis.devActivity.available
                        ? formatCount(analysis.devActivity.matchedPrCount)
                        : 'Not available'}
                    </Heading>
                    <Text>
                      {analysis.devActivity.available
                        ? `${formatCount(analysis.devActivity.provisionalPrCount)} provisional · ${formatCount(analysis.devActivity.weakPrCount)} weak`
                        : 'GitHub not connected'}
                    </Text>
                  </Stack>
                </Box>

                <Box xcss={kpiMetricCardStyle}>
                  <Stack space="space.050">
                    <Text weight="bold">Test Evidence Coverage</Text>
                    <Heading size="medium">
                      {formatPercent(testCoverageValue)}
                    </Heading>
                    <Text>
                      {formatCount(analysis.stats.issuesWithTestEvidence)} of{' '}
                      {formatCount(analysis.stats.totalIssues)} issue(s) with test/QA signals
                    </Text>
                  </Stack>
                </Box>
              </Inline>
            </Stack>

            {/* Primary Workspace Tabs */}
            <Tabs id="codezy-dashboard-tabs">
              <TabList>
                <Tab>Overview</Tab>
                <Tab>Risks ({analysis.risks.length})</Tab>
                <Tab>Issues ({issues.length})</Tab>
                <Tab>Dev Evidence ({githubPrs.length})</Tab>
                <Tab>AI Summary</Tab>
                <Tab>Integrations</Tab>
              </TabList>

              {/* Tab 1: Overview */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.250">
                    {/* C. Evidence Completeness Breakdown */}
                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Heading size="medium">Evidence Completeness</Heading>
                          <Lozenge appearance={getEvidenceStatusAppearance(analysis.scoring.evidenceStatus)}>
                            {getEvidenceStatusLabel(analysis.scoring.evidenceStatus)}
                          </Lozenge>
                        </Inline>
                        <Text>
                          Readiness Score reflects observed problems. Readiness requires passing every evidence gate below.
                        </Text>
                        <SectionMessage appearance="information" title="How overall evidence coverage is calculated">
                          <Text>
                            Overall coverage is the rounded average of three equal parts: Jira issue coverage (100% when issues exist),
                            verified strong PR coverage (0% when GitHub is unavailable or no code PR is verified), and test/QA
                            coverage. A release with Jira evidence but no verified PR or test evidence is therefore 33%
                            (100 + 0 + 0 divided by 3), not 33 of 100 issues covered.
                          </Text>
                        </SectionMessage>

                        <Inline space="space.150" shouldWrap>
                          <Box xcss={completenessItemStyle}>
                            <Stack space="space.075">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Jira Issue Coverage</Text>
                                <Text weight="bold">{formatPercent(jiraCoverageValue)}</Text>
                              </Inline>
                              {getProgressRatio(jiraCoverageValue) !== null && (
                                <ProgressBar
                                  value={getProgressRatio(jiraCoverageValue)}
                                  ariaLabel={`Jira issue coverage ${jiraCoverageValue}%`}
                                  appearance={jiraCoverageValue === 100 ? 'success' : 'default'}
                                />
                              )}
                              <Text>
                                {formatCount(analysis.stats.totalIssues)} issue(s) loaded (
                                {formatCount(analysis.stats.resolvedIssues)} resolved)
                              </Text>
                            </Stack>
                          </Box>

                          <Box xcss={completenessItemStyle}>
                            <Stack space="space.075">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Strong Verified PR Coverage</Text>
                                <Text weight="bold">
                                  {codePrCoverageValue === null
                                    ? 'N/A'
                                    : formatPercent(codePrCoverageValue)}
                                </Text>
                              </Inline>
                              {getProgressRatio(codePrCoverageValue) !== null && (
                                <ProgressBar
                                  value={getProgressRatio(codePrCoverageValue)}
                                  ariaLabel={`Strong verified PR coverage ${codePrCoverageValue}%`}
                                  appearance={
                                    requiredCodePrCoverageValue !== null &&
                                    codePrCoverageValue >= requiredCodePrCoverageValue &&
                                    analysis.devActivity.available
                                      ? 'success'
                                      : 'default'
                                  }
                                />
                              )}
                              <Text>
                                {codePrCoverageValue === null
                                  ? 'Pure non-code release (PR not required)'
                                  : `${formatCount(analysis.stats.codeIssuesWithStrongPr)}/${formatCount(analysis.stats.codeIssuesCount)} code issue(s) · Required: ${formatPercent(requiredCodePrCoverageValue)}`}
                              </Text>
                            </Stack>
                          </Box>

                          <Box xcss={completenessItemStyle}>
                            <Stack space="space.075">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Test / QA Coverage</Text>
                                <Text weight="bold">{formatPercent(testCoverageValue)}</Text>
                              </Inline>
                              {getProgressRatio(testCoverageValue) !== null && (
                                <ProgressBar
                                  value={getProgressRatio(testCoverageValue)}
                                  ariaLabel={`Test evidence coverage ${testCoverageValue}%`}
                                  appearance={
                                    testCoverageValue >= 50 &&
                                    !evidenceGapItems.some((g) => g.code === 'INSUFFICIENT_TEST_EVIDENCE')
                                      ? 'success'
                                      : 'default'
                                  }
                                />
                              )}
                              <Text>
                                {formatCount(analysis.stats.issuesWithTestEvidence)}/
                                {formatCount(analysis.stats.totalIssues)} issue(s) · Target: 50% (or passing CI test checks)
                              </Text>
                            </Stack>
                          </Box>

                          <Box xcss={completenessItemStyle}>
                            <Stack space="space.075">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">GitHub API Reliability</Text>
                                <Lozenge appearance={githubReliability?.appearance || 'default'}>
                                  {githubReliability?.label || 'Not available'}
                                </Lozenge>
                              </Inline>
                              <Text>{githubReliability?.summary || 'Status not available.'}</Text>
                              {githubReliability?.flags?.length > 0 && (
                                <TagGroup>
                                  {githubReliability.flags.map((flag) => (
                                    <Tag key={`gh-flag-${flag}`} text={flag} color="yellowLight" />
                                  ))}
                                </TagGroup>
                              )}
                            </Stack>
                          </Box>
                        </Inline>
                      </Stack>
                    </Box>

                    {/* D. Dedicated Evidence Gaps Section */}
                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Heading size="medium">Evidence Gaps ({evidenceGapItems.length})</Heading>
                          <Lozenge appearance={evidenceGapItems.length === 0 && analysis.scoring.evidenceStatus === 'complete' ? 'success' : 'default'}>
                            {evidenceGapItems.length === 0 ? 'No blocking gaps' : `${evidenceGapItems.length} open gap(s)`}
                          </Lozenge>
                        </Inline>
                        {evidenceGapItems.length === 0 ? (
                          <SectionMessage appearance="success">
                            <Text>All required evidence gates passed.</Text>
                          </SectionMessage>
                        ) : (
                          <DynamicTable
                            head={evidenceGapHead}
                            rows={evidenceGapRows}
                            emptyView="No evidence gaps reported."
                          />
                        )}
                      </Stack>
                    </Box>

                    {/* E. Separated Risk Summary */}
                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Heading size="medium">Risk Summary</Heading>
                        <Inline space="space.150" shouldWrap>
                          <Box xcss={riskBucketCardStyle}>
                            <Stack space="space.050">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Confirmed Blockers & Risks</Text>
                                <Badge appearance={confirmedBlockers.length > 0 ? 'important' : 'default'}>
                                  {confirmedBlockers.length}
                                </Badge>
                              </Inline>
                              <Text>Verified issues backed by observed Jira or strong GitHub facts.</Text>
                              {confirmedBlockers.length > 0 && (
                                <Text>Critical: {confirmedCriticalCount}</Text>
                              )}
                            </Stack>
                          </Box>

                          <Box xcss={riskBucketCardStyle}>
                            <Stack space="space.050">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Potential / Observed Risks</Text>
                                <Badge appearance={potentialRisks.length > 0 ? 'primary' : 'default'}>
                                  {potentialRisks.length}
                                </Badge>
                              </Inline>
                              <Text>Incomplete workflow signals (open PRs, pending reviews, unassigned work).</Text>
                            </Stack>
                          </Box>

                          <Box xcss={riskBucketCardStyle}>
                            <Stack space="space.050">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Unknown Evidence</Text>
                                <Badge appearance="default">{analysis.unknowns.length}</Badge>
                              </Inline>
                              <Text>Missing or unavailable signals (0 score penalty; not proof of failure).</Text>
                            </Stack>
                          </Box>

                          <Box xcss={riskBucketCardStyle}>
                            <Stack space="space.050">
                              <Inline spread="space-between" alignBlock="center">
                                <Text weight="bold">Provisional Associations</Text>
                                <Badge appearance="default">
                                  {prSections.provisionalPrs.length + prSections.weakPrs.length}
                                </Badge>
                              </Inline>
                              <Text>
                                {prSections.provisionalPrs.length} medium · {prSections.weakPrs.length} weak PR(s) excluded from verified coverage.
                              </Text>
                            </Stack>
                          </Box>
                        </Inline>

                        <Inline space="space.200" shouldWrap>
                          <Box xcss={chartCardStyle}>
                            <BarChart
                              title="Risks & Unknowns by Severity"
                              data={riskChartData}
                              xAccessor="severity"
                              yAccessor="count"
                            />
                          </Box>
                          <Box xcss={chartCardStyle}>
                            <BarChart
                              title="Release Issue Breakdown"
                              data={issueStatusChartData}
                              xAccessor="bucket"
                              yAccessor="count"
                            />
                          </Box>
                        </Inline>
                      </Stack>
                    </Box>

                    {/* F. Explicit Non-Code Exemptions */}
                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Heading size="medium">
                            Explicit Non-Code Exemptions ({exemptionRows.length})
                          </Heading>
                          <Lozenge appearance="default">Not verified code changes</Lozenge>
                        </Inline>
                        <Text>
                          Non-code exemptions exclude explicitly labeled Jira issues from PR coverage requirements. They do not represent verified code changes.
                        </Text>
                        {exemptionRows.length === 0 ? (
                          <Text>No issues in this release have an applied non-code exemption.</Text>
                        ) : (
                          <DynamicTable
                            head={exemptionHead}
                            rows={exemptionTableRows}
                            emptyView="No exempted issues."
                          />
                        )}
                      </Stack>
                    </Box>

                    {/* Transparent Score Breakdown */}
                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Heading size="medium">Deterministic Score Breakdown</Heading>
                        <Text>{analysis.scoring.formulaSummary}</Text>
                        <DynamicTable
                          head={breakdownHead}
                          rows={breakdownRows}
                          emptyView="No point deductions applied."
                        />
                        {analysis.scoring.cappedByCriticalBlocker && (
                          <SectionMessage appearance="error">
                            <Text>
                              Raw score was {analysis.scoring.rawScore}/100, capped at{' '}
                              {analysis.scoring.criticalCapValue}/100 because at least one confirmed critical blocker exists.
                            </Text>
                          </SectionMessage>
                        )}
                      </Stack>
                    </Box>
                  </Stack>
                </Box>
              </TabPanel>

              {/* Tab 2: Risks */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.200">
                    <Inline space="space.200" alignBlock="end" shouldWrap>
                      <Box xcss={filterSelectBoxStyle}>
                        <Label labelFor="risk-severity-filter">Filter risks & evidence</Label>
                        <Select
                          inputId="risk-severity-filter"
                          value={riskFilter}
                          onChange={(opt) =>
                            setRiskFilter(opt || { label: 'All risks', value: 'all' })
                          }
                          options={[
                            { label: `All risks (${analysis.risks.length})`, value: 'all' },
                            { label: `Confirmed only (${confirmedBlockers.length})`, value: 'confirmed' },
                            { label: `Potential only (${potentialRisks.length})`, value: 'potential' },
                            { label: `Critical (${analysis.riskCounts.critical})`, value: 'critical' },
                            { label: `High (${analysis.riskCounts.high})`, value: 'high' },
                            { label: `Medium (${analysis.riskCounts.medium})`, value: 'medium' },
                            { label: `Low (${analysis.riskCounts.low})`, value: 'low' },
                            { label: `Unknown evidence (${analysis.unknowns.length})`, value: 'unknown' },
                          ]}
                        />
                      </Box>
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Text>
                          Critical <Badge appearance="important">{analysis.riskCounts.critical}</Badge>
                        </Text>
                        <Text>
                          High <Badge appearance="primary">{analysis.riskCounts.high}</Badge>
                        </Text>
                        <Text>
                          Medium <Badge appearance="default">{analysis.riskCounts.medium}</Badge>
                        </Text>
                        <Text>
                          Low <Badge appearance="default">{analysis.riskCounts.low}</Badge>
                        </Text>
                      </Inline>
                    </Inline>

                    <DynamicTable
                      head={riskHead}
                      rows={riskRows}
                      rowsPerPage={10}
                      emptyView="No items match the selected filter."
                    />
                  </Stack>
                </Box>
              </TabPanel>

              {/* Tab 3: Issues */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.200">
                    <Box xcss={filterSelectBoxStyle}>
                      <Label labelFor="issue-status-filter">Filter Jira issues</Label>
                      <Select
                        inputId="issue-status-filter"
                        value={issueFilter}
                        onChange={(opt) =>
                          setIssueFilter(opt || { label: 'All issues', value: 'all' })
                        }
                        options={[
                          { label: `All issues (${issues.length})`, value: 'all' },
                          { label: `Unresolved (${analysis.stats.unresolvedIssues})`, value: 'unresolved' },
                          { label: `Done (${analysis.stats.resolvedIssues})`, value: 'done' },
                          { label: 'Blocked by open dependency', value: 'blocked' },
                          { label: 'Unassigned & unresolved', value: 'unassigned' },
                          { label: `Exempted non-code (${exemptionRows.length})`, value: 'exempted' },
                        ]}
                      />
                    </Box>

                    <DynamicTable
                      head={issueHead}
                      rows={issueRows}
                      rowsPerPage={10}
                      emptyView={
                        issues.length === 0
                          ? 'No Jira issues are assigned to this release.'
                          : 'No issues match this filter.'
                      }
                    />
                  </Stack>
                </Box>
              </TabPanel>

              {/* Tab 4: Dev Evidence (tiered by backend match strength) */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.250">
                    <SectionMessage
                      appearance={
                        analysis.devActivity.status === GITHUB_STATUS.CONNECTED
                          ? githubReliability?.isHealthy
                            ? 'success'
                            : 'warning'
                          : analysis.devActivity.status === GITHUB_STATUS.PUBLIC_ONLY
                            ? 'information'
                            : 'warning'
                      }
                      title={`GitHub Status: ${getGithubShortLabel(analysis.devActivity.status)}`}
                    >
                      <Text>{analysis.devActivity.message}</Text>
                    </SectionMessage>

                    {!analysis.devActivity.available ? (
                      <EmptyState
                        header="GitHub evidence is not connected"
                        description="CodeZy never fabricates pull request, review, or CI activity. Open the Integrations tab to map a GitHub repository to this Jira project."
                      />
                    ) : (
                      <Stack space="space.250">
                        {/* Tier counts strip */}
                        <Box xcss={subtleStripStyle}>
                          <Inline space="space.200" alignBlock="center" shouldWrap>
                            <Text>
                              Verified (Strong):{' '}
                              <Badge appearance={prSections.verifiedPrs.length > 0 ? 'added' : 'default'}>
                                {prSections.verifiedPrs.length}
                              </Badge>
                            </Text>
                            <Text>
                              Provisional (Medium):{' '}
                              <Badge appearance="default">{prSections.provisionalPrs.length}</Badge>
                            </Text>
                            <Text>
                              Weak (Unverified):{' '}
                              <Badge appearance="default">{prSections.weakPrs.length}</Badge>
                            </Text>
                            <Text>
                              Closed-Unmerged:{' '}
                              <Badge appearance="default">{prSections.closedUnmergedPrs.length}</Badge>
                            </Text>
                            <Text>
                              Unverified Failures:{' '}
                              <Badge appearance={prSections.unverifiedObservedFailures.length > 0 ? 'important' : 'default'}>
                                {prSections.unverifiedObservedFailures.length}
                              </Badge>
                            </Text>
                          </Inline>
                        </Box>

                        {/* 1. Strong Verified PR Evidence */}
                        <Box xcss={surfaceCardStyle}>
                          <Stack space="space.150">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Heading size="medium">Verified PR Evidence (Strong)</Heading>
                              <Lozenge appearance="success">Strong (Verified)</Lozenge>
                            </Inline>
                            <Text>
                              Strongly matched open or merged pull requests counted toward verified PR coverage, review checks, and CI risk rules.
                            </Text>
                            <DynamicTable
                              head={prHead}
                              rows={verifiedPrRows}
                              rowsPerPage={10}
                              emptyView="No strongly verified PR links matched this release. Include exact Jira keys (for example in branch names or PR titles) to link verified evidence."
                            />
                          </Stack>
                        </Box>

                        {/* 2. Provisional PR Matches (Medium) */}
                        <Box xcss={surfaceCardStyle}>
                          <Stack space="space.150">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Heading size="medium">Provisional PR Matches (Medium)</Heading>
                              <Lozenge appearance="moved">Medium (Provisional)</Lozenge>
                            </Inline>
                            <Text>
                              Requires manual verification. Provisional matches do not count toward verified PR coverage or trigger critical score caps.
                            </Text>
                            <DynamicTable
                              head={prHead}
                              rows={provisionalPrRows}
                              rowsPerPage={5}
                              emptyView="No provisional (medium-strength) PR associations detected."
                            />
                          </Stack>
                        </Box>

                        {/* 3. Weak Associations */}
                        <Box xcss={surfaceCardStyle}>
                          <Stack space="space.150">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Heading size="medium">Weak Associations (Unverified)</Heading>
                              <Lozenge appearance="default">Weak (Unverified)</Lozenge>
                            </Inline>
                            <Text>
                              Low-confidence associations (for example external forks, negated/reverted references, or incidental body mentions). Excluded from verified coverage and scoring penalties.
                            </Text>
                            <DynamicTable
                              head={prHead}
                              rows={weakPrRows}
                              rowsPerPage={5}
                              emptyView="No weak PR associations detected."
                            />
                          </Stack>
                        </Box>

                        {/* 4. Closed-Unmerged PRs */}
                        <Box xcss={surfaceCardStyle}>
                          <Stack space="space.150">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Heading size="medium">Closed-Unmerged PRs (Historical)</Heading>
                              <Lozenge appearance="default">Excluded from active checks</Lozenge>
                            </Inline>
                            <Text>
                              Closed without merging. Retained for audit visibility only and excluded from open-PR, review, and CI risk rules.
                            </Text>
                            <DynamicTable
                              head={prHead}
                              rows={closedPrRows}
                              rowsPerPage={5}
                              emptyView="No closed-unmerged PRs associated with this release."
                            />
                          </Stack>
                        </Box>

                        {/* 5. Unverified Observed Failures */}
                        <Box xcss={surfaceCardStyle}>
                          <Stack space="space.150">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Heading size="medium">Unverified Observed Failures</Heading>
                              <Lozenge appearance={prSections.unverifiedObservedFailures.length > 0 ? 'moved' : 'default'}>
                                Manual review advised
                              </Lozenge>
                            </Inline>
                            <Text>
                              Reported review or CI failures on provisional, weak, or closed-unmerged PRs. These did not penalize the Readiness Score, but should be checked before ignoring them.
                            </Text>
                            <DynamicTable
                              head={unverifiedFailureHead}
                              rows={unverifiedFailureRows}
                              rowsPerPage={5}
                              emptyView="No reported review or CI failures on unverified PR associations."
                            />
                          </Stack>
                        </Box>
                      </Stack>
                    )}
                  </Stack>
                </Box>
              </TabPanel>

              {/* Tab 5: AI Summary */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.200">
                    <Inline space="space.150" alignBlock="center" shouldWrap>
                      <LoadingButton
                        appearance="primary"
                        isLoading={aiLoading}
                        isDisabled={aiLoading}
                        onClick={handleGenerateAiSummary}
                      >
                        {aiResult?.status === 'ok'
                          ? 'Regenerate Gemini Summary'
                          : 'Generate AI Release Summary'}
                      </LoadingButton>
                      <Button appearance="default" onClick={handleOpenReport}>
                        Open Full Markdown Report
                      </Button>
                      {activeSummary?.generatedBy === 'gemini' ? (
                        <Lozenge appearance="success">Google Gemini ({aiResult?.model})</Lozenge>
                      ) : (
                        <Lozenge appearance="default">Deterministic engine summary</Lozenge>
                      )}
                    </Inline>

                    {aiResult?.reason && (
                      <SectionMessage appearance="information">
                        <Text>{aiResult.reason}</Text>
                      </SectionMessage>
                    )}

                    {aiError && !aiResult?.reason && (
                      <SectionMessage appearance="warning">
                        <Text>{aiError}</Text>
                      </SectionMessage>
                    )}

                    {activeSummary && (
                      <Box xcss={surfaceCardStyle}>
                        <Stack space="space.200">
                          <Stack space="space.050">
                            <Heading size="medium">Overall Assessment</Heading>
                            <Text>{activeSummary.overallAssessment}</Text>
                          </Stack>

                          <Stack space="space.050">
                            <Heading size="small">Management Summary</Heading>
                            <Text>{activeSummary.managementSummary}</Text>
                          </Stack>

                          <Stack space="space.050">
                            <Heading size="small">Main Blockers</Heading>
                            {activeSummary.mainBlockers?.length > 0 ? (
                              <List type="unordered">
                                {activeSummary.mainBlockers.map((b, i) => (
                                  <ListItem key={`blocker-${i}`}>
                                    <Text>{b}</Text>
                                  </ListItem>
                                ))}
                              </List>
                            ) : (
                              <Text>No critical or high-severity blockers detected.</Text>
                            )}
                          </Stack>

                          <Stack space="space.050">
                            <Heading size="small">Recommended Next Actions</Heading>
                            <List type="ordered">
                              {(activeSummary.prioritizedActions || []).map((a, i) => (
                                <ListItem key={`action-${i}`}>
                                  <Text>{a}</Text>
                                </ListItem>
                              ))}
                            </List>
                          </Stack>

                          <Stack space="space.050">
                            <Heading size="small">Missing / Unknown Evidence</Heading>
                            {activeSummary.missingEvidence?.length > 0 ? (
                              <List type="unordered">
                                {activeSummary.missingEvidence.map((m, i) => (
                                  <ListItem key={`missing-${i}`}>
                                    <Text>{m}</Text>
                                  </ListItem>
                                ))}
                              </List>
                            ) : (
                              <Text>No evidence gaps flagged.</Text>
                            )}
                          </Stack>

                          <HelperMessage>
                            AI explains verified evidence only. The{' '}
                            {analysis.scoring.score === null ? 'N/A' : `${analysis.scoring.score}/100`}{' '}
                            Readiness Score, "{analysis.scoring.readinessLabel}" label, and "
                            {getEvidenceStatusLabel(analysis.scoring.evidenceStatus)}" evidence status are always computed deterministically.
                          </HelperMessage>
                        </Stack>
                      </Box>
                    )}
                  </Stack>
                </Box>
              </TabPanel>

              {/* Tab 6: Integrations */}
              <TabPanel>
                <Box paddingBlockStart="space.200">
                  <Stack space="space.250">
                    {!backendAvailable && (
                      <SectionMessage appearance="warning" title="Manifest upgrade required">
                        <Text>
                          Deploy the updated app, upgrade installation, and restart the Forge tunnel to enable backend KVS storage, GitHub egress, Gemini AI, and Rovo Agent.
                        </Text>
                      </SectionMessage>
                    )}

                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Heading size="medium">GitHub Repository Mapping ({selectedProject?.key})</Heading>
                        <Text>
                          Map this Jira project to its GitHub repository so CodeZy can verify linked pull requests, reviews, and CI checks. Secrets are never entered here.
                        </Text>

                        <Box xcss={repoInputBoxStyle}>
                          <Stack space="space.100">
                            <Label labelFor="github-repo-input">Repository (owner/repo or GitHub URL)</Label>
                            <Textfield
                              id="github-repo-input"
                              placeholder="octocat/hello-world"
                              value={repoInput}
                              onChange={(e) => setRepoInput(e.target.value)}
                              isDisabled={!backendAvailable || !canAdminProject}
                            />
                            {!canAdminProject && backendAvailable && (
                              <HelperMessage>
                                Only Jira project administrators can change this mapping. You can still test access to the saved repository below.
                              </HelperMessage>
                            )}
                          </Stack>
                        </Box>

                        <ButtonGroup label="GitHub mapping actions">
                          <LoadingButton
                            appearance="primary"
                            isLoading={configSaving}
                            isDisabled={!backendAvailable || !canAdminProject || configSaving}
                            onClick={() => handleSaveRepoConfig(false)}
                          >
                            Save Mapping
                          </LoadingButton>
                          <LoadingButton
                            appearance="default"
                            isLoading={testingGithub}
                            isDisabled={!backendAvailable || !repoInput.trim() || testingGithub}
                            onClick={handleTestGithub}
                          >
                            Test Connection
                          </LoadingButton>
                          <Button
                            appearance="subtle"
                            isDisabled={!backendAvailable || !canAdminProject || !repoConfig?.repo || configSaving}
                            onClick={() => handleSaveRepoConfig(true)}
                          >
                            Clear Mapping
                          </Button>
                        </ButtonGroup>

                        {configMessage && (
                          <SectionMessage appearance={configMessage.appearance}>
                            <Text>{configMessage.text}</Text>
                          </SectionMessage>
                        )}

                        {githubTestResult && (
                          <SectionMessage
                            appearance={
                              githubTestResult.status === GITHUB_STATUS.CONNECTED
                                ? 'success'
                                : githubTestResult.status === GITHUB_STATUS.PUBLIC_ONLY
                                  ? 'information'
                                  : 'error'
                            }
                          >
                            <Text>{githubTestResult.message}</Text>
                          </SectionMessage>
                        )}
                      </Stack>
                    </Box>

                    <Box xcss={surfaceCardStyle}>
                      <Stack space="space.150">
                        <Heading size="medium">Backend Credentials & Rovo Agent Status</Heading>
                        <Text>
                          API keys and tokens live exclusively in encrypted Forge environment variables on the backend (configured via CLI — never in source code or chat).
                        </Text>
                        <List type="unordered">
                          <ListItem>
                            <Text>
                              <Code>GITHUB_TOKEN</Code>:{' '}
                              <Lozenge appearance={integrationFlags.hasGithubToken ? 'success' : 'default'}>
                                {integrationFlags.hasGithubToken ? 'Configured' : 'Not set (public repos only)'}
                              </Lozenge>
                            </Text>
                          </ListItem>
                          <ListItem>
                            <Text>
                              <Code>GEMINI_API_KEY</Code>:{' '}
                              <Lozenge appearance={integrationFlags.hasGeminiKey ? 'success' : 'default'}>
                                {integrationFlags.hasGeminiKey ? 'Configured' : 'Not set (deterministic summary active)'}
                              </Lozenge>
                            </Text>
                          </ListItem>
                          <ListItem>
                            <Text>
                              <Code>GEMINI_MODEL</Code>: <Code>{integrationFlags.geminiModel}</Code>
                            </Text>
                          </ListItem>
                          <ListItem>
                            <Text>
                              <Code>rovo:agent</Code>: <Lozenge appearance="default">CodeZy Release Sentinel</Lozenge>{' '}
                              (read-only GET actions; requires Rovo enabled on your Atlassian Cloud site)
                            </Text>
                          </ListItem>
                        </List>
                        <CodeBlock
                          language="powershell"
                          text={`forge variables set --encrypt -e development   # set GITHUB_TOKEN, GITHUB_ALLOWED_OWNERS, or GEMINI_API_KEY interactively\nforge variables set GEMINI_MODEL gemini-2.5-flash -e development`}
                        />
                      </Stack>
                    </Box>
                  </Stack>
                </Box>
              </TabPanel>
            </Tabs>
          </Stack>
        ) : null}

        {/* Full Release Report Modal */}
        <ModalTransition>
          {isReportModalOpen && (
            <Modal onClose={() => setIsReportModalOpen(false)} width="large">
              <ModalHeader>
                <ModalTitle>CodeZy Release Readiness Report (Markdown)</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <Text>
                    Copy this verified report into Confluence, a release ticket, or a team update.
                  </Text>
                  <CodeBlock language="markdown" text={reportMarkdown} shouldWrapLongLines />
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="primary" onClick={() => setIsReportModalOpen(false)}>
                  Close
                </Button>
              </ModalFooter>
            </Modal>
          )}
        </ModalTransition>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(<App />);
