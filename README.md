# CodeZy — AI Release Sentinel

**Know what's at risk before you release.**

CodeZy is an Atlassian Forge application for Jira Cloud that connects real Jira release data with verified GitHub pull request, review, and CI evidence to produce an **explainable, deterministic release-readiness assessment** — paired with grounded Google Gemini explanations and read-only Atlassian Rovo Agent actions.

---

## Architecture Overview

- **Jira Integration (`src/services/jira-service.js`, `src/frontend/services/jira-release-service.js`)**
  - Uses Jira Cloud REST API v3 with `.asUser()` / `requestJira` so Jira enforces user permissions automatically.
  - Paginates projects (`/rest/api/3/project/search`), versions (`/rest/api/3/project/{key}/version`), and issues via enhanced JQL search (`POST /rest/api/3/search/jql` with `nextPageToken` and explicit `fields`).
  - Extracts real inward/outward blocker links from `fields.issuelinks`.
  - M-3: Backend resolves Jira browse URLs exclusively from trusted Jira `/rest/api/3/serverInfo` and Forge invocation `context.siteUrl` (HTTPS-only exact-origin validation; frontend `payload.siteUrl` is never trusted).
- **Deterministic Risk Engine & Evidence Gate (`src/core/risk-engine.js`, `src/core/constants.js`)**
  - Separates **confirmed risks**, **potential risks**, and **unknown / missing evidence**.
  - Displays a deterministic **Readiness Score (0–100)** separately from **readiness verdict / evidence confidence** (`evidenceStatus`: `complete` | `partial` | `insufficient`).
  - Enforces Phase 4C evidence trust (`strong` open/merged PRs only for verified coverage & penalties; `medium` provisional; `weak` and closed-unmerged PRs excluded from penalties and coverage).
  - Enforces Phase 4E readiness evidence completeness gate (a score of `100` never automatically yields `Ready` when evidence is incomplete, provisional, rate-limited, truncated, or partially failed).
- **GitHub Integration (`src/services/github-service.js`, `src/services/config-service.js`)**
  - Stores only **non-secret** project↔repository mappings (`owner/repo`) in tenant-isolated Forge KVS (`@forge/kvs`).
  - H-1: Writing or testing new/changed repo mappings requires Jira `ADMINISTER_PROJECTS` (ordinary users with `BROWSE_PROJECTS` can test only the already-saved repo). When `GITHUB_TOKEN` is set, `GITHUB_ALLOWED_OWNERS` **must** also be set or requests fail closed.
  - M-4: Unified `fetchImpl` + `AbortController` timeouts, HTTP 429 / primary & secondary 403 rate-limit handling, bounded pagination, latest check-run dedupe, chronological review sorting, and honest `partialError` diagnostics.
  - M-5: Structured `matchStrength` (`strong` / `medium` / `weak`) and `matchDetails` across branches, titles, commit trailers, and bodies, rejecting lowercase prose false positives and downgrading forks, negations/reverts, incidental body mentions, and closed-unmerged PRs.
- **Google Gemini Integration (`src/services/gemini-service.js`)**
  - Backend-only using `GEMINI_API_KEY` and configurable `GEMINI_MODEL` (default `gemini-2.5-flash`, validated against path traversal and slashes via shared `sanitizeGeminiModelName`).
  - M-1: Minimized structured evidence only (no private repository slugs, resolved issues, raw Jira summaries, PR titles, branch names, emails, URLs, or tokens).
  - M-2: `systemInstruction` separated from untrusted `contents`, `responseSchema`, `maxOutputTokens: 1024`, 32 KB/64 KB size caps, cross-project key & PR reference validation, URL/Markdown link stripping, and contradiction blocking. Gemini never modifies the score or readiness label and falls back to `src/core/report-builder.js` on errors.
- **Atlassian Rovo Agent (`rovo:agent` + `src/resolvers/rovo-actions.js`)**
  - Registers **CodeZy Release Sentinel** with 3 read-only (`actionVerb: GET`) actions: `codezy-list-releases`, `codezy-analyze-release`, and `codezy-issue-risk`.
  - Validates project keys before calling Jira, preserves `.asUser()` / `assertCanBrowseProject`, and exposes Phase 4C/4E fields (`evidenceStatus`, `evidenceGaps`, `codePrCoverage`, `requiredCodePrCoverage`, `testCoverage`, `nonCodeIssuesCount`, `exemptedIssueKeys`, `unverifiedPrEvidence`, `matchStrength`, `matchDetails`, `partialError`).
  - *Requirement:* Rovo must be enabled/licensed on the target Atlassian Cloud site.
- **Forge UI Kit (`src/frontend/main-ui-kit/`, `src/frontend/services/display-helpers.js`)**
  - Global Dashboard (`jira-global-page.jsx`): Enterprise header, separated Readiness Score / Readiness / Evidence Status KPIs, Evidence Completeness, Evidence Gaps, Risk Summary, Explicit Non-Code Exemptions, Overview / Risks / Issues / Dev Evidence (5 strength-tiered sections) / AI Summary / Integrations tabs, and Markdown Report modal.
  - Issue Panel (`jira-issue-panel.jsx`): Focused release association, non-code/QA labels, blockers, linked PRs with match strength/sources/review/CI state, risks vs unknowns, and recommendations.
  - Includes graceful live Jira-only fallback before manifest upgrades are deployed.

---

## Deterministic Readiness Scoring & Phase 4E Evidence Gate

### Evidence Coverage Formula

Overall evidence coverage is the rounded average of three equal components:

```text
Jira coverage       = 100% when at least one issue is loaded
Verified PR coverage = strong PR coverage for code issues; 0% if GitHub is unavailable
Test/QA coverage     = percentage of release issues with test or QA evidence

Overall coverage = round((Jira coverage + Verified PR coverage + Test/QA coverage) / 3)
```

For a release with Jira issues but no verified PR links and no test/QA evidence, the result is
`33%`: `(100 + 0 + 0) / 3`, rounded down to `33`. This means one-third evidence has been loaded
from Jira, not that 33% of Jira issues are covered. Missing evidence is not counted as successful
evidence. Empty releases return `0%` overall coverage and `Insufficient Evidence`.

- **Empty release (0 issues):** `score = null`, label = **`Insufficient Evidence`**.
- **Base score (≥1 issue):** Start at **100**.
- **Confirmed risk deductions (capped per category):**
  - Unresolved Critical/Highest/Blocker/P0 issue: `-15` each (cap `-45`)
  - Unresolved High/P1 issue: `-8` each (cap `-32`)
  - Unresolved Medium/Low/other issue: `-3` each (cap `-18`)
  - Unresolved `is blocked by` dependency: `-10` each (cap `-30`)
  - Overdue unresolved issue: `-6` each (cap `-18`)
  - Failed CI check on strongly verified PR: `-15` each (cap `-45`)
  - Strongly verified PR with `CHANGES_REQUESTED` review: `-10` each (cap `-20`)
- **Potential risk deductions (capped per category):**
  - Open/unmerged strongly verified PR: `-6` each (cap `-24`)
  - Open strongly verified PR pending code review: `-4` each (cap `-16`)
  - Unresolved unassigned issue: `-2` each (cap `-8`)
  - Target release date passed with unresolved work: `-10` (once)
- **Unknown / Missing evidence:** **0 points deducted**. Tracked separately under `unknowns` and `evidenceGaps`.
- **Critical Blocker Cap:** Any confirmed critical blocker caps the final score at **`59`** (`At Risk`).
- **Readiness decision order (strict priority):**
  1. No Jira issues → **`Insufficient Evidence`** (`score: null`)
  2. Confirmed critical blocker or `score < 50` → **`At Risk`**
  3. Any observed non-critical risk or active work (`unresolvedIssues > 0`, `blockedDependencyCount > 0`, `openPrs > 0`, `changesRequestedPrs > 0`, `pendingReviews > 0`, `pendingChecks > 0`, or `score < 80`) → **`Needs Attention`**
  4. Evidence completeness gate fails (`evidenceGaps.length > 0`) → **`Insufficient Evidence`**
  5. All readiness & evidence gates pass → **`Ready`**
- **Evidence gate thresholds (code releases):**
  - Strong, open/merged PR coverage: **`100%`** for `≤ 3` code issues, **`≥ 80%`** for `> 3` code issues.
  - Test/QA evidence: **`≥ 50%`** coverage, **or** verified CI test check run when `unknownChecks === 0` and required PR coverage is met.
  - GitHub reliability checks: blocks `Ready` on `GITHUB_UNAVAILABLE`, `GITHUB_RATE_LIMITED`, `GITHUB_PARTIAL_FAILURE`, `GITHUB_PRS_TRUNCATED`, `GITHUB_ENRICHMENT_TRUNCATED`, `UNKNOWN_CI_STATUS`, `REVIEW_PARTIAL_ERROR`, and `PROVISIONAL_PR_MATCHES` (`medium` matches). Unrelated `weak` PRs do not block complete strong evidence; observed failures on unverified PRs are surfaced via `UNKNOWN_UNVERIFIED_PR_FAILURE` (`0` penalty).
- **Non-code exemptions:**
  - Only explicit Jira labels (`no-code`, `docs-only`, `non-code`, `no-pr`) exempt an issue from PR coverage.
  - **Bugs are never auto-exempted** — a Bug with a non-code label also requires `stakeholder-approved`, `exemption-approved`, or `qa-approved`.
  - Pure non-code releases require no PRs, only completed work and at least one explicit QA/stakeholder sign-off label (`qa-passed`, `qa-approved`, `qa-verified`, `tested`, `stakeholder-approved`, `exemption-approved`).

---

## Local Verification (Tests & Lint)

Run the Node.js built-in test suite (unit tests, mocked integration tests, and static UI/security checks):

```powershell
cd C:\Users\HP\codegeist-project\CodeZy
npm test
```

Run Forge linter:

```powershell
cd C:\Users\HP\codegeist-project\CodeZy
npm ci
npm test
npm run lint
```

### Continuous Integration (GitHub Actions)

The workflow in `.github/workflows/ci.yml` runs on `push` and `pull_request` with minimal `contents: read` permissions:
- `npm ci` (deterministic lockfile install)
- `npm test` (runs all 22 automated suites without external credentials)
- `npm run lint` (runs `forge lint`; requires `@forge/cli` in the runner environment)

---

## Secure Credential Setup, Deploy & Upgrade (PowerShell)

Because `manifest.yml` declares `storage:app`, external fetch egress (`api.github.com`, `generativelanguage.googleapis.com`), and `rovo:agent`, deploying triggers a **major version upgrade** (`MAJOR_VERSION_RULE`).

### 1. Configure encrypted backend secrets interactively
Never paste API keys or tokens into chat, source files, or command arguments:

```powershell
cd C:\Users\HP\codegeist-project\CodeZy
forge variables set --encrypt -e development
# Enter key: GITHUB_TOKEN           (GitHub PAT with read access to repos/PRs/checks)
# Run again for: GITHUB_ALLOWED_OWNERS  (REQUIRED whenever GITHUB_TOKEN is set; comma-separated org/user allowlist, e.g. my-org,my-user)
# Run again for: GEMINI_API_KEY         (Google AI Studio Gemini API key)

# Optional: override Gemini model (non-secret)
forge variables set GEMINI_MODEL gemini-2.5-flash -e development
```

> **Fail-safe note (H-1):** If `GITHUB_TOKEN` is configured without `GITHUB_ALLOWED_OWNERS`, GitHub requests fail closed (`ALLOWLIST_MISSING`) so the shared token cannot access arbitrary private repositories.

### 2. Deploy and approve the major version upgrade (egress + storage + Rovo)

```powershell
cd C:\Users\HP\codegeist-project\CodeZy
forge deploy --non-interactive -e development --approve MAJOR_VERSION_RULE
```

### 3. Upgrade the installed app on your Jira development site

```powershell
forge install --non-interactive --upgrade --site <your-site>.atlassian.net --product jira --environment development
```

### 4. Restart your running Forge tunnel
Stop your current tunnel (`Ctrl+C`) and restart it after any `manifest.yml` change:

```powershell
forge tunnel -e development
```

*(Note: If your development site does not have Rovo enabled and installation reports a Rovo entitlement error, remove the `rovo:agent` and `action` blocks plus the 3 `rovo-*-fn` functions from `manifest.yml`, then re-run `forge lint` and deploy.)*

---

## Security & Scopes Summary

- `read:jira-work` — read projects, versions, issues, links, `serverInfo`, and check user project permissions.
- `storage:app` — store non-secret Jira project ↔ GitHub `owner/repo` mappings in tenant-isolated Forge KVS.
- `external.fetch.backend`:
  - `api.github.com` (`inScopeEUD: false`) — fetch PRs, commits, reviews, and check runs.
  - `generativelanguage.googleapis.com` (`inScopeEUD: true`) — generate grounded explanations from minimized, redacted, non-PII Jira/release-derived evidence.
- All tokens/keys are backend-only via encrypted Forge environment variables.
- Jira browse URLs enforce HTTPS-only exact-origin validation against trusted `serverInfo` / Forge `context.siteUrl`; external links enforce `http:` / `https:` via `sanitizeHttpUrl`.

---

## Known Limitations

- **Live verification status:** Jira Cloud UI (Global Page, 5-column Evidence Gaps table with clickable Jira links and `Recommended Action`, Full Markdown Report modal, `Generate AI Release Summary` deterministic fallback, read-only Integrations tab, and `KAN-6` Issue Panel) has been verified live against `sudharshan16.atlassian.net` (`v3.2.0`, `KAN` / `CodeZy Demo v1.0`, public GitHub mode). Live authenticated private-repo GitHub (`GITHUB_TOKEN` + `GITHUB_ALLOWED_OWNERS`), live Google Gemini (`GEMINI_API_KEY`), and live Rovo Agent chat remain pending live runtime configuration on a Rovo-enabled site; automated tests cover all of those paths via unit and mocked integration suites.
- **Raw GitHub diagnostics omitted from frontend:** `analysis-service.js` intentionally does not forward raw `github.diagnostics` (`failedByEndpoint`, `skippedEnrichmentCount`) to the frontend; the UI displays reliability strictly from `analysis.devActivity` and `analysis.scoring.evidenceGaps`.
- **Single CI test check / release-level non-code sign-off:** A single verified CI test check satisfies the test-evidence alternative when `unknownChecks === 0` and required PR coverage is met; pure non-code releases pass once at least one exempted issue carries a sign-off label.
- **Label integrity for non-Bugs:** Jira users permitted to edit labels on a `Task`/`Story` can add `no-code`; exempted counts and keys are surfaced explicitly in the dashboard, reports, Rovo responses, and Gemini context for auditability.
- **Issue panel summary fields:** `buildIssuePanelAnalysis` surfaces issue labels and `unknowns` (including `UNKNOWN_BUG_EXEMPTION_UNAPPROVED`) without returning a separate `evidenceStatus` or `exemptedIssueKeys` field.
- **Major-version lint & Runs on Atlassian status:** `forge lint` exits with code `0` (`No issues found.`) once deployed with `--approve MAJOR_VERSION_RULE`. Because `manifest.yml` declares external backend egress (`api.github.com` and `generativelanguage.googleapis.com`), `RUNS_ON_ATLASSIAN` evaluates to `false` (`HAS_DEFINED_EGRESS: true`).

---

## Troubleshooting & Rollback

### Common Troubleshooting
- **`GITHUB_TOKEN` configured without `GITHUB_ALLOWED_OWNERS`:** GitHub requests fail closed with `ALLOWLIST_MISSING`. Set `GITHUB_ALLOWED_OWNERS` to a comma-separated list of permitted GitHub owners/orgs.
- **`GEMINI_API_KEY` missing or rate-limited (HTTP 429):** CodeZy automatically falls back to `buildDeterministicSummary` and labels the summary as deterministic fallback without altering the Readiness Score.
- **Rovo entitlement error during `forge install`:** If the target Jira site does not have Rovo enabled, remove `rovo:agent`, `action`, and the `rovo-*-fn` functions from `manifest.yml`, then re-run `forge lint` and `forge deploy`.
- **Minimum GitHub Token Access:** Use a fine-grained PAT with read-only access to **Pull requests**, **Commit statuses**, **Checks**, and **Metadata** for the mapped repository only.

### Rollback
1. Check recent deployments:
   ```powershell
   forge deploy list -e development
   ```
2. Roll back code in Git or redeploy the previous known-good commit/version:
   ```powershell
   git checkout <previous-good-sha>
   forge deploy --non-interactive -e development
   ```
3. Verify the installation status on Jira:
   ```powershell
   forge install list
   ```
