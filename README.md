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

## Safety rules

It never merges and creates draft pull requests only. Every action should include evidence and a confidence level. Never change or delete tests to make a repair pass.

## Built with

Tirion, Omega, SonarCloud, GitHub Actions, and Hugging Face Spaces.

## Setup

Set these environment variable names as Space secrets: `GITHUB_TOKEN`, `TARGET_REPO`, `STATE_REPO`, `LLM_API_KEY`, `LLM_MODEL`, `POLL_MINUTES`, and `REPORT_TIME`. Copy `.env.example` for local configuration. In Hugging Face, open the Space **Settings**, add each private value under **Variables and secrets**, and choose **Secret** for credentials. Do not commit `.env`.

## Deploy on Hugging Face Spaces

1. Create a new Space and select the Docker SDK.
2. Add the environment secrets described above.
3. Push this repository to the Space's Git remote.
4. Wait for the Docker build, then open the Space URL. The app serves its status page on port 7860.

## Pull-the-plug test

Restart the Space from its settings. State is stored as JSON on the `agent-state` branch of `STATE_REPO`. After restart, check the incident list and verify that already-seen incidents do not get a second pull request.

## Logs

Timestamped JSONL entries are written to `logs/morning-green.jsonl`; heartbeat entries are emitted every five minutes. The service mirrors state to the `agent-state` branch. The status page shows recent local log lines.

## Running tests locally

Install Node.js 22.18 or later, then run `npm ci`, `npm run typecheck`, `npm run build`, and `npm test`.

## SonarCloud quality gate

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=Abzeth_Morning-Green&metric=alert_status)](https://sonarcloud.io/dashboard?id=Abzeth_Morning-Green)

Configure `SONAR_ORG` and `SONAR_PROJECT_KEY` as repository variables and `SONAR_TOKEN` as a secret.

## License

MIT – see LICENSE
