# CodeZy — Manual QA, Clean-Install & Demo Guide

## 1. Live Jira & GitHub Manual QA (`sudharshan16.atlassian.net`)
1. Open Jira Cloud (`https://sudharshan16.atlassian.net`) and navigate to **Apps → CodeZy — AI Release Sentinel**.
2. Select project **KAN** and release **CodeZy Demo v1.0**.
3. Open the **Integrations** tab and verify the GitHub repository mapping (`owner/repo`) and backend credential status (`GITHUB_TOKEN`, `GEMINI_API_KEY`).
4. Click **Analyze Release** (or **Refresh**) and verify:
   - Top banner shows **Readiness Verdict**, **Readiness Score** (`0–100`), **Main Reason**, and **Highest-priority action**.
   - **Evidence Completeness** shows Jira issue coverage, verified PR coverage, Test/QA coverage, and the 33% formula explanation when PR/test evidence is `0%`.
   - **Evidence Gaps** table lists `Category`, `Status` (`Missing`, `Unavailable`, `Partial`, `Unverified`), `Reason`, `Recommended Action`, and clickable Jira links (`KAN-5`, `KAN-6`).
   - **Dev Evidence** tab separates `Strong`, `Medium (Provisional)`, `Weak`, and `Closed-Unmerged` PRs, plus review and CI check statuses.
5. Open a Jira issue in the release (e.g., `KAN-6`) and expand **CodeZy Release Intelligence** to verify release membership, linked PRs, risks, missing evidence, and deduplicated next actions.

## 2. Gemini AI vs. Deterministic Fallback QA
- **When `GEMINI_API_KEY` is NOT configured:** Click **Generate AI Release Summary** in the **AI Summary** tab. Confirm it displays the deterministic fallback summary, labels the source as deterministic fallback, and keeps the Readiness Score and Readiness Label unchanged.
- **When `GEMINI_API_KEY` IS configured:** Click **Generate AI Release Summary**. Confirm Gemini explains the exact deterministic verdict, blockers, actions, and missing evidence without inventing Jira keys, PR numbers, or altering the Readiness Score.

## 3. Rovo Agent QA (`CodeZy Release Sentinel`)
On a Rovo-enabled Jira site:
1. Open Atlassian Rovo Chat and select **CodeZy Release Sentinel**.
2. Ask: `"Is this release ready?"` (or provide project `KAN` and release `CodeZy Demo v1.0`).
3. Verify the agent calls `codezy-list-releases` / `codezy-analyze-release` and reports the exact same Readiness Score, Readiness Label, blockers, and missing evidence as the CodeZy dashboard.

## 4. QA Sign-Off Checklist
- [x] `npm test` (108 passed, 0 failed across 22 suites)
- [x] `forge lint` (No issues found)
- [x] `git diff --check` (clean)
- [ ] Live `GITHUB_TOKEN` + `GITHUB_ALLOWED_OWNERS` private-repo verification
- [ ] Live `GEMINI_API_KEY` verification
- [ ] Live Rovo Agent chat verification on a Rovo-enabled site
- [ ] Remote GitHub Actions CI run after branch push

## 5. Clean-Install Test (Disposable Jira Site)
1. Deploy to a clean Forge environment or disposable site:
   ```powershell
   forge deploy --non-interactive -e development --approve MAJOR_VERSION_RULE
   forge install --non-interactive --site <disposable-site>.atlassian.net --product jira --environment development
   ```
2. Verify `forge install list` shows `Up-to-date`, then repeat Section 1–3 on the disposable site.

## 6. Demo Plan (< 5 Minutes)
Refer to `CodeZy-Portfolio-Package/Demo/Demo-Script.txt` (recorded runtime `03:53` at `1920x1080`):
1. **Intro & Problem (0:00–0:35):** Why release readiness fails when Jira and GitHub signals are disconnected.
2. **Release Dashboard & Verdict (0:35–1:20):** Show `KAN` / `CodeZy Demo v1.0`, Readiness Score vs. Evidence Status.
3. **Evidence Gaps & Next Actions (1:20–2:00):** Walk through the 5-column Evidence Gaps table and clickable Jira links.
4. **GitHub PR & CI Evidence (2:00–2:40):** Show Strong/Medium/Weak PR separation and CI/review checks.
5. **AI Summary / Fallback & Issue Panel (2:40–3:25):** Show `Generate AI Release Summary` (deterministic fallback or Gemini) and `KAN-6` Issue Panel.
6. **Rovo & Closing Value (3:25–3:53):** Show Rovo Agent readiness actions and closing summary.
