# Morning Green

Wake up to a green main branch.

## The problem

Overnight CI failures are often found after developers arrive. That costs the morning to identify the failing change, collect logs, and start a repair.

## How it works

Six roles watch, diagnose, locate, repair, validate, and report.

```mermaid
flowchart LR
  W[Watcher] --> T[Triage agent]
  T --> B[Bisect agent]
  B --> F[Fixer agent]
  F --> G[Gatekeeper]
  G --> R[Briefer]
```

Each Night Shift run performs one cycle and exits. GitHub Actions starts a cycle every 15 minutes.

## Safety rules

Morning Green never merges. It opens draft pull requests only, caps open pull requests at five, and never changes tests. Each incident keeps evidence and a confidence level. State is stored in GitHub, not on the runner disk.

## Built with

Tirion, Omega, TypeScript, Node.js 22, SonarCloud, and GitHub Actions.

## Setup

The workflow uses the built-in `GITHUB_TOKEN` and the current repository as `STATE_REPO`. Set these repository variables and secrets:

- Variables: `TARGET_REPO`, `LLM_MODEL`, and `REPORT_TIME` (optional; `TARGET_REPO` defaults to this repository).
- Secret: `LLM_API_KEY` (optional; without it, the fixer falls back to a source-only revert or marks the incident for a person).
- SonarCloud CI variables: `SONAR_ORG` and `SONAR_PROJECT_KEY`.
- SonarCloud CI secret: `SONAR_TOKEN`.

For local runs, copy `.env.example` and set `GITHUB_TOKEN`, `TARGET_REPO`, and `STATE_REPO`. Do not commit `.env` or real tokens.

## Deploy on GitHub Actions

1. Keep this workflow on the repository's default branch: `.github/workflows/night-shift.yml`.
2. Add the variables and secret listed above in **Settings → Secrets and variables → Actions**.
3. Enable Actions for the repository. The schedule starts a cycle every 15 minutes; use **Actions → Night Shift → Run workflow** to start one cycle now.
4. Check the run page for its result and download its log artifact.

To turn Night Shift off, open **Actions → Night Shift → … → Disable workflow**. Use **Enable workflow** there to turn it back on.

## Six-hour unattended run

Leave Night Shift enabled for six hours. Its 15-minute schedule runs about 24 short cycles; each cycle exits within the 12-minute job limit. You do not need to keep a terminal or container running. The **Run workflow** button starts one immediate cycle but does not replace the schedule.

## Pull-the-plug test

1. Start a cycle with **Run workflow**.
2. Cancel it after an incident step has been saved to GitHub.
3. Start another cycle.
4. Check that it resumes from the saved incident and does not create a duplicate pull request or report issue.

The workflow concurrency setting prevents overlapping cycles. State is saved as JSON on the `night-shift-state` branch after each step.

## Logs

Each cycle writes timestamped JSONL to `logs/night-shift.jsonl` and appends those entries to `logs/night-shift.jsonl` on the `night-shift-state` branch. The workflow uploads the per-cycle file as an artifact named `night-shift-<run id>`.

## Running tests locally

Install Node.js 22 or later, then run `npm ci`, `npm run typecheck`, `npm run build`, and `npm test`. Run one cycle with `npm run cycle` after setting the required environment variables.

## SonarCloud quality gate

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=Abzeth_Morning-Green&metric=alert_status)](https://sonarcloud.io/dashboard?id=Abzeth_Morning-Green)

The CI workflow waits for the SonarCloud quality gate. It does not change the gate.

## License

MIT – see LICENSE
