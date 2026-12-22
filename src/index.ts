import 'dotenv/config';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { appendStateLog, loadState, saveState } from './state.js';
import { bisect, changedSourceFiles, closePull, createDraft, gateState, gh, jobLog, latestRunJob, poll, reportIssue, rerunJob, runAttempt } from './github.js';
import { proposePatch } from './agents.js';
import { classifyWithOmega } from './triage.js';
import { safeRevertChanges } from './revert.js';
import type { Config, Incident } from './types.js';

const required = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
};
const config: Config = {
  token: required('GITHUB_TOKEN'),
  targetRepo: required('TARGET_REPO'),
  stateRepo: required('STATE_REPO'),
  model: process.env.LLM_MODEL || 'openai:gpt-4o-mini',
  pollMinutes: Number(process.env.POLL_MINUTES ?? 15),
  reportTime: process.env.REPORT_TIME ?? '07:00'
};
const state = await loadState(config);
const runId = process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`;
let eventCounter = 0;
await mkdir('logs', { recursive: true });
await writeFile('logs/night-shift.jsonl', '');

function redact(value: unknown): unknown {
  const secrets = [config.token, process.env.LLM_API_KEY].filter((secret): secret is string => Boolean(secret));
  if (typeof value === 'string') return secrets.reduce((text, secret) => text.replaceAll(secret, '[REDACTED]'), value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
  }
  return value;
}

async function log(event: string, data: unknown = {}, eventId = `${runId}:${event}:${++eventCounter}`) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), event_id: eventId, event, data: redact(data) });
  await appendFile('logs/night-shift.jsonl', `${line}\n`);
  await appendStateLog(config, line);
  await saveState(config, state);
}

async function persist(incident: Incident, event: string) {
  incident.updatedAt = new Date().toISOString();
  await log(event, incident, `${runId}:incident:${incident.id}:${event}:${incident.attempts}`);
}

async function processIncident(incident: Incident) {
  if (incident.status === 'TRIAGE') {
    const result = await gh(config, `/repos/${config.targetRepo}/actions/runs/${incident.runId}/jobs`);
    const failed = result.jobs?.find((job: any) => job.conclusion === 'failure');
    if (!failed) {
      incident.status = 'NEEDS_HUMAN';
      incident.evidence += '\nNo failed job details returned.';
      await persist(incident, 'no-failed-job');
      return;
    }
    incident.jobId = failed.id;
    incident.jobName = failed.name;
    incident.rerunAttempt = await runAttempt(config, incident.runId);
    incident.status = 'RERUN_REQUESTING';
    await persist(incident, 'rerun-prepared');
  }

  if (incident.status === 'RERUN_REQUESTING' && incident.jobId) {
    const attempt = await runAttempt(config, incident.runId);
    if (incident.rerunAttempt !== undefined && attempt > incident.rerunAttempt) {
      incident.status = 'RERUN_PENDING';
      await persist(incident, 'rerun-already-started');
      return;
    }
    const response = await rerunJob(config, incident.jobId);
    if (response < 200 || response >= 300) {
      incident.status = 'NEEDS_HUMAN';
      incident.evidence += `\nRerun request returned HTTP ${response}.`;
      await persist(incident, 'rerun-rejected');
      return;
    }
    incident.status = 'RERUN_PENDING';
    await persist(incident, 'rerun-requested');
    return;
  }

  if (incident.status === 'RERUN_PENDING' && incident.jobName) {
    const job = await latestRunJob(config, incident.runId, incident.jobName);
    if (!job || job.status !== 'completed') return;
    incident.jobId = job.id;
    if (job.conclusion === 'success') {
      incident.classification = 'FLAKY';
      incident.confidence = 'high';
      incident.status = 'RESOLVED_FLAKY';
      await persist(incident, 'rerun-passed');
      return;
    }
    const excerpt = await jobLog(config, job.id);
    incident.evidence += `\nRerun failed (${job.conclusion}).\n${excerpt.slice(-4000)}`;
    incident.classification = await classifyWithOmega(incident.evidence, config.model, process.env.LLM_API_KEY ?? '');
    incident.status = 'FIXING';
    incident.attempts = 0;
    await persist(incident, 'rerun-failed');
    return;
  }

  if (incident.status === 'FIXING') {
    if (incident.attempts >= 3) {
      incident.status = 'NEEDS_HUMAN';
      await persist(incident, 'attempt-limit');
      return;
    }
    if (!incident.headSha) {
      incident.status = 'NEEDS_HUMAN';
      await persist(incident, 'missing-culprit');
      return;
    }
    if (!incident.culprit) {
      incident.culprit = state.lastGreenSha ? await bisect(config, state.lastGreenSha, incident.headSha) : incident.headSha;
      await persist(incident, 'culprit-found');
    }
    if (!incident.proposedChanges) {
      const files = await changedSourceFiles(config, incident.culprit);
      let changes: Array<{ path: string; content: string | null }> | null = await proposePatch(config, incident.evidence, files);
      if (!changes?.length) {
        changes = await safeRevertChanges(config, incident.culprit);
        if (changes.length) incident.evidence += '\nNo safe model patch was available; a source-only revert was proposed.';
      }
      if (!changes.length) {
        incident.status = 'NEEDS_HUMAN';
        incident.evidence += '\nNo safe source patch or revert was available; no files were changed.';
        await persist(incident, 'fix-unavailable');
        return;
      }
      incident.proposedChanges = changes;
      incident.attempts += 1;
      incident.status = 'PATCH_READY';
      await persist(incident, 'patch-ready');
      return;
    }
    incident.status = 'PATCH_READY';
    await persist(incident, 'patch-resumed');
  }

  if (incident.status === 'PATCH_READY' && incident.headSha && incident.proposedChanges) {
    incident.prUrl = await createDraft(config, incident.id, incident.headSha, incident.proposedChanges);
    incident.status = 'GATE_PENDING';
    incident.confidence = 'medium';
    await persist(incident, 'draft-pr-created');
    return;
  }

  if (incident.status === 'GATE_PENDING' && incident.prUrl) {
    const pulls = await gh(config, `/repos/${config.targetRepo}/pulls?state=open&per_page=100`);
    const pr = pulls.find((item: any) => item.html_url === incident.prUrl);
    if (!pr) {
      incident.status = 'NEEDS_HUMAN';
      await persist(incident, 'draft-pr-missing');
      return;
    }
    const gate = await gateState(config, pr.head.sha);
    if (gate === 'pending') return;
    if (gate === 'fail') {
      await closePull(config, incident.prUrl);
      incident.status = 'NEEDS_HUMAN';
      incident.evidence += '\nCI or SonarCloud checks failed; draft PR closed.';
      await persist(incident, 'gate-failed');
      return;
    }
    incident.status = 'READY_FOR_REVIEW';
    incident.confidence = 'high';
    await persist(incident, 'gate-passed');
  }
}

async function check() {
  const runs = await poll(config);
  for (const run of runs.workflow_runs ?? []) {
    if (state.incidents.some((item) => item.id === String(run.id))) continue;
    const green = await gh(config, `/repos/${config.targetRepo}/actions/runs?branch=main&status=success&per_page=50`);
    const previousGreen = (green.workflow_runs ?? []).find((item: any) => new Date(item.created_at).getTime() < new Date(run.created_at).getTime());
    if (previousGreen) state.lastGreenSha = previousGreen.head_sha;
    const incident: Incident = {
      id: String(run.id), runId: run.id, status: 'TRIAGE',
      evidence: `${run.name ?? 'Workflow'} failed on ${run.head_sha}`,
      confidence: 'low', attempts: 0, headSha: run.head_sha, updatedAt: new Date().toISOString()
    };
    state.incidents.push(incident);
    await persist(incident, 'incident-detected');
  }
}

async function dailyReport() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  if (now.toTimeString().slice(0, 5) < config.reportTime || state.lastReportDate === date) return;
  const body = state.incidents.map((item) => `## Incident ${item.id}\n- Classification: ${item.classification ?? 'unknown'}\n- Culprit commit: ${item.culprit ?? 'unknown'}\n- Evidence: ${(item.evidence || 'none').slice(-1200)}\n- PR: ${item.prUrl ?? 'none'}\n- Confidence: ${item.confidence}\n- Status: ${item.status}`).join('\n\n') || 'No incidents detected.';
  await reportIssue(config, date, body);
  state.lastReportDate = date;
  await log('daily-report-created-or-updated', { date }, `${runId}:report:${date}`);
}

async function runCycle() {
  await log('heartbeat', { runId }, `${runId}:heartbeat`);
  await check();
  for (const incident of state.incidents) await processIncident(incident);
  await dailyReport();
  await log('cycle-complete', { runId }, `${runId}:complete`);
}

try {
  await runCycle();
} catch (error) {
  const message = redact(error instanceof Error ? error.message : String(error));
  const line = JSON.stringify({ timestamp: new Date().toISOString(), event_id: `${runId}:cycle-error`, event: 'cycle-error', data: { message } });
  await appendFile('logs/night-shift.jsonl', `${line}\n`).catch(() => undefined);
  await appendStateLog(config, line).then(() => saveState(config, state)).catch(() => undefined);
  console.error('Night Shift cycle failed; see GitHub Actions logs.');
  process.exitCode = 1;
}
