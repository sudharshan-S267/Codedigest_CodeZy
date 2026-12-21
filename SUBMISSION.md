# CodeZy — AI Release Sentinel (Codegeist Submission Package)

> **Tagline:** Know what's at risk before you release.  
> **Category:** Apps for Software Teams (Atlassian Jira Cloud / Forge UI Kit + Rovo)

---

## 1. Elevator Pitch

Software teams often ship releases without a complete picture of unresolved Jira work, unmerged pull requests, pending code reviews, failed CI checks, blocked dependencies, or missing test evidence. **CodeZy — AI Release Sentinel** connects Jira release data with GitHub pull-request, review, and CI evidence inside Jira Cloud using a **deterministic risk engine and evidence completeness gate**, paired with **grounded Google Gemini explanations** and **read-only Atlassian Rovo Agent actions**.

---

## 2. Core Features

1. **Separated Readiness Score vs. Evidence Confidence (Phase 4E)**
   - **Readiness Score (`0–100`)** measures observed delivery readiness risks (critical blockers cap the score at `59` / `At Risk`).
   - **Readiness Label (`Ready` / `Needs Attention` / `At Risk` / `Insufficient Evidence`)** and **Evidence Status (`Complete` / `Partial` / `Insufficient`)** prevent false green releases: a release with `100/100` score and missing PR/CI evidence never receives `Ready`.
2. **Evidence-Aware GitHub Matching (M-4 & M-5)**
   - Classifies PR-to-Jira links as **Strong**, **Medium** (provisional), or **Weak** (fork/negated/body-only), and excludes closed-unmerged PRs from active risk penalties and coverage.
   - Handles HTTP 429 / primary & secondary 403 rate limits, timeouts, pagination truncation, and partial API failures honestly.
3. **Actionable Evidence Gaps Dashboard (KAN-6)**
   - Displays `Category` + `Source` (`Jira + GitHub`, `Jira / CI`, `GitHub API`), `Status` (`Missing`, `Unavailable`, `Partial`, `Unverified`), `Reason`, `Recommended Action`, and clickable Jira issue links (`+{N} more` overflow handling).
4. **Issue-Level Release Intelligence Panel (`jira:issuePanel`)**
   - Surfaces release membership, blocker dependencies, linked PRs with match strength/review/CI state, issue-level risks vs. unknown evidence, and concrete recommendations directly inside Jira issues.
5. **Grounded AI Explanations & Markdown Release Reports**
   - Sends only minimized, redacted, non-PII structured evidence to Google Gemini (`systemInstruction` separated from untrusted data, `responseSchema`, cross-project key & URL validation, and deterministic fallback).
   - Generates a copy/export-ready Markdown Release Readiness Report with trusted Jira browse links.
6. **Atlassian Rovo Agent (`CodeZy Release Sentinel`)**
   - Exposes three read-only (`GET`) Rovo actions: `codezy-list-releases`, `codezy-analyze-release`, and `codezy-issue-risk`, preserving `.asUser()` permissions and deterministic evidence fields.

---

## 3. Architecture & Forge Platform Alignment

- **Runtime & UI:** Atlassian Forge (`nodejs26.x`, `arm64`, `256 MB`) with native `@forge/react` UI Kit (`render: native`) — zero raw HTML or third-party UI frameworks.
- **Minimal Scopes:** `read:jira-work`, `storage:app` (tenant-isolated KVS for non-secret `owner/repo` mappings).
- **External Backend Egress:** `api.github.com` (`inScopeEUD: false`) and `generativelanguage.googleapis.com` (`inScopeEUD: true`).
- **Security Controls:**
  - **H-1:** Mandatory Jira `projectKey`, `/mypermissions` check before KVS/GitHub access, `ADMINISTER_PROJECTS` required for changing mappings, fail-closed `GITHUB_ALLOWED_OWNERS` when `GITHUB_TOKEN` is set.
  - **M-1 / M-2:** Minimized Gemini payload + prompt-injection & output validation + deterministic fallback.
  - **M-3:** Trusted Jira origin derived from `/rest/api/3/serverInfo` and Forge `context.siteUrl` (HTTPS exact-origin validation).

---

## 4. Live Demo Walkthrough (7-Part Flow)

1. **Open CodeZy Global Page in Jira Cloud (`KAN` / `CodeZy Demo v1.0`):** Show the compact status header (`Jira: Connected`, `GitHub: Public mode`, `Gemini AI: Fallback only`) and the separated KPIs (`94/100` Readiness Score, `Needs Attention`, `Insufficient` Evidence Status at `33%`).
2. **Inspect Evidence Gaps & Clickable Links:** Walk through the 5-column Evidence Gaps table (`Category`, `Status`, `Reason`, `Recommended Action`, `Related Issues`) and click `KAN-6` / `KAN-5` to jump directly to Jira.
3. **Explore Risks, Issues & 5-Tier Dev Evidence Tabs:** Show how confirmed vs. potential risks, unresolved issues, and Strong/Medium/Weak/Closed-Unmerged PR tiers are kept strictly separate.
4. **Open Full Markdown Report Modal:** Click `Generate Report` to inspect the deterministic Markdown report with scoring breakdown, evidence gate codes, and trusted Jira links.
5. **Trigger AI Release Summary (Deterministic Fallback / Gemini):** Click `Generate AI Release Summary` in the `AI Summary` tab and show that the deterministic score and readiness label are never overridden.
6. **Inspect Issue Panel (`KAN-6`):** Open `KAN-6` and expand `CodeZy Release Intelligence` to show issue-scoped release status, blockers, missing PR/test evidence, and next actions.
7. **Review Integrations & Rovo Readiness:** Open the `Integrations` tab (read-only) to show project repository mapping, backend credential status, and Rovo Agent actions.

---

## 5. Verification & Known Limitations

- **Automated Tests:** `108 passed, 0 failed` across 22 suites (`npm test`), including unit, security, UI Kit static compliance, Rovo action handler tests, and mocked E2E integration suites.
- **Forge Lint:** `No issues found.` (`forge lint` exit `0` on `v3.2.0`).
- **Live Jira Cloud QA (`sudharshan16.atlassian.net`):** Verified Global Page, Evidence Gaps table, Markdown Report modal, AI Summary fallback, Integrations tab, and `KAN-6` Issue Panel (`0` CodeZy/Forge bridge errors).
- **Pending Live Runtime Credentials:** Live authenticated private-repo GitHub (`GITHUB_TOKEN` + `GITHUB_ALLOWED_OWNERS`), live Google Gemini (`GEMINI_API_KEY`), and live Rovo Agent chat on a Rovo-enabled site have not yet been exercised in a live tenant.
- **Runs on Atlassian:** `RUNS_ON_ATLASSIAN` evaluates to `false` (`HAS_DEFINED_EGRESS: true`) because CodeZy connects to `api.github.com` and `generativelanguage.googleapis.com`.
- **Dependency Advisory (`npm audit`):** 8 high-severity transitive entries from `prosemirror-view < 1.42.3` (`GHSA-c8x8-7fp4-3x9w`) via `@forge/react` / `@forge/bridge`; CodeZy renders no ProseMirror paste editor (`ACCEPTED LIMITATION`).
