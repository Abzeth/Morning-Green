import 'dotenv/config';
import { createServer } from 'node:http';
import { mkdir, appendFile, readFile, writeFile } from 'node:fs/promises';
import { loadState, saveState } from './state.js';
import { poll, gh, rerunJob, jobLog, jobState, changedSourceFiles, createDraft, gateState, closePull, reportIssue, bisect } from './github.js';
import { classifyWithOmega } from './triage.js';
import { proposePatch } from './agents.js';
import { safeRevertChanges } from './revert.js';
import type { Config, Incident } from './types.js';

const required = (key: string) => { const value = process.env[key]; if (!value) throw new Error(`Missing required environment variable: ${key}`); return value; };
const config: Config = { token: required('GITHUB_TOKEN'), targetRepo: required('TARGET_REPO'), stateRepo: required('STATE_REPO'), model: process.env.LLM_MODEL ?? 'openai:gpt-4o-mini', pollMinutes: Number(process.env.POLL_MINUTES ?? 10), reportTime: process.env.REPORT_TIME ?? '07:00' };
if (!Number.isFinite(config.pollMinutes) || config.pollMinutes < 1) throw new Error('POLL_MINUTES must be at least 1');
const started = Date.now();
let lastHeartbeat = new Date().toISOString();
const state = await loadState(config);
await mkdir('logs', { recursive: true });
await writeFile('logs/morning-green.jsonl', state.logs?.length ? `${state.logs.join('\n')}\n` : '');

async function log(event: string, data: unknown = {}) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), event, data });
  await appendFile('logs/morning-green.jsonl', `${line}\n`);
  state.logs = [...(state.logs ?? []), line].slice(-5000);
  await saveState(config, state);
}
async function persist(incident: Incident, event: string) { incident.updatedAt = new Date().toISOString(); await log(event, incident); }
async function processIncident(incident: Incident) {
  if (incident.status === 'RERUN_PENDING' && incident.jobId) {
    const outcome = await jobState(config, incident.jobId);
    if (!outcome || outcome === 'queued' || outcome === 'in_progress' || outcome === 'waiting') return;
    if (outcome === 'success') { incident.classification = 'FLAKY'; incident.confidence = 'high'; incident.status = 'RESOLVED_FLAKY'; await persist(incident, 'rerun-passed'); return; }
    const logExcerpt = await jobLog(config, incident.jobId);
    incident.evidence += `\nRerun failed (${outcome}).\n${logExcerpt.slice(-4000)}`;
    incident.classification = await classifyWithOmega(incident.evidence, config.model, process.env.LLM_API_KEY ?? '');
    incident.status = 'FIXING';
    incident.attempts = 0;
    await persist(incident, 'rerun-failed');
  }
  if (incident.status === 'FIXING') {
    if (incident.attempts >= 3) { incident.status = 'NEEDS_HUMAN'; await persist(incident, 'attempt-limit'); return; }
    if (!incident.headSha) { incident.status = 'NEEDS_HUMAN'; await persist(incident, 'missing-culprit'); return; }
    incident.culprit = state.lastGreenSha ? await bisect(config, state.lastGreenSha, incident.headSha) : incident.headSha;
    incident.attempts += 1;
    const files = await changedSourceFiles(config, incident.culprit);
    let changes: Array<{ path: string; content: string | null }> | null = await proposePatch(config, incident.evidence, files);
    if (!changes?.length) {
      changes = await safeRevertChanges(config, incident.culprit);
      if (changes.length) incident.evidence += '\nNo safe model patch was available; a source-only revert was proposed.';
    }
    if (!changes.length) { incident.status = 'NEEDS_HUMAN'; incident.evidence += '\nNo safe source patch or revert was available; no files were changed.'; await persist(incident, 'fix-unavailable'); return; }
    incident.prUrl = await createDraft(config, incident.id, incident.headSha, changes);
    incident.status = 'GATE_PENDING';
    incident.confidence = files.length ? 'medium' : 'low';
    await persist(incident, 'draft-pr-created');
  }
  if (incident.status === 'GATE_PENDING' && incident.prUrl) {
    const pulls = await gh(config, `/repos/${config.targetRepo}/pulls?state=open&per_page=100`);
    const pr = pulls.find((item: any) => item.html_url === incident.prUrl);
    if (!pr) { incident.status = 'NEEDS_HUMAN'; await persist(incident, 'draft-pr-missing'); return; }
    const gate = await gateState(config, pr.head.sha);
    if (gate === 'pending') return;
    if (gate === 'fail') { await closePull(config, incident.prUrl); incident.status = 'NEEDS_HUMAN'; incident.evidence += '\nCI or SonarCloud checks failed; draft PR closed.'; await persist(incident, 'gate-failed'); return; }
    incident.status = 'READY_FOR_REVIEW'; incident.confidence = 'high'; await persist(incident, 'gate-passed');
  }
}
async function check() {
  const runs = await poll(config);
  for (const run of runs.workflow_runs ?? []) {
    let incident = state.incidents.find((item) => item.id === String(run.id));
    if (!incident) {
      const green = await gh(config, `/repos/${config.targetRepo}/actions/runs?branch=main&status=success&per_page=50`);
      const previousGreen = (green.workflow_runs ?? []).find((item: any) => new Date(item.created_at).getTime() < new Date(run.created_at).getTime());
      if (previousGreen) state.lastGreenSha = previousGreen.head_sha;
      incident = { id: String(run.id), runId: run.id, status: 'TRIAGE', evidence: `${run.name ?? 'Workflow'} failed on ${run.head_sha}`, confidence: 'low', attempts: 0, headSha: run.head_sha, updatedAt: new Date().toISOString() };
      state.incidents.push(incident);
      await persist(incident, 'incident-detected');
    }
    if (incident.status !== 'TRIAGE') { await processIncident(incident); continue; }
    const result = await gh(config, `/repos/${config.targetRepo}/actions/runs/${run.id}/jobs`);
    const failed = result.jobs?.find((job: any) => job.conclusion === 'failure');
    if (!failed) { incident.status = 'NEEDS_HUMAN'; incident.evidence += '\nNo failed job details returned.'; await persist(incident, 'no-failed-job'); continue; }
    incident.jobId = failed.id;
    incident.evidence += `\nFailed job: ${failed.name}.`;
    const rerun = await rerunJob(config, failed.id);
    if (rerun < 200 || rerun >= 300) { incident.status = 'NEEDS_HUMAN'; incident.evidence += ` Rerun request returned HTTP ${rerun}.`; await persist(incident, 'rerun-rejected'); continue; }
    incident.status = 'RERUN_PENDING';
    incident.attempts = 1;
    await persist(incident, 'rerun-requested');
  }
  await saveState(config, state);
}
async function dailyReport() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  if (now.toTimeString().slice(0, 5) < config.reportTime || state.lastReportDate === date) return;
  const body = state.incidents.map((item) => `## Incident ${item.id}\n- Classification: ${item.classification ?? 'unknown'}\n- Culprit commit: ${item.culprit ?? 'unknown'}\n- Evidence: ${(item.evidence || 'none').slice(-1200)}\n- PR: ${item.prUrl ?? 'none'}\n- Confidence: ${item.confidence}\n- Status: ${item.status}`).join('\n\n') || 'No incidents detected.';
  await reportIssue(config, date, body);
  state.lastReportDate = date;
  await log('daily-report-created-or-updated', { date });
}
let cycleRunning = false;
async function cycle() {
  if (cycleRunning) return;
  cycleRunning = true;
  try { await check(); for (const incident of state.incidents) await processIncident(incident); await dailyReport(); }
  finally { cycleRunning = false; }
}
async function heartbeat() { lastHeartbeat = new Date().toISOString(); await log('heartbeat', { lastHeartbeat }); }
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
createServer(async (_request, response) => {
  const recent = await readFile('logs/morning-green.jsonl', 'utf8').catch(() => '');
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<h1>Morning Green</h1><p>Uptime: ${Math.floor((Date.now() - started) / 1000)} seconds</p><p>Last heartbeat: ${escapeHtml(lastHeartbeat)}</p><h2>Incidents</h2><pre>${escapeHtml(JSON.stringify(state.incidents, null, 2))}</pre><h2>Recent logs</h2><pre>${escapeHtml(recent.split('\n').slice(-25).join('\n'))}</pre>`);
}).listen(7860, '0.0.0.0');
await cycle().catch((error) => log('cycle-error', { error: String(error) }));
setInterval(() => { cycle().catch((error) => log('cycle-error', { error: String(error) })); }, config.pollMinutes * 60_000);
setInterval(() => { heartbeat().catch(console.error); }, 5 * 60_000);
