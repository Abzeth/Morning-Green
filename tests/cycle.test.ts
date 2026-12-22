import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Incident } from '../src/types.js';

type Scenario = {
  incidents?: Incident[];
  lastGreenSha?: string;
  lastReportDate?: string;
  reportTime?: string;
  runs?: any[];
  jobs?: any[];
  runAttempt?: number;
  latestJob?: any;
  gate?: 'pass' | 'fail' | 'pending';
  patch?: Array<{ path: string; content: string | null }> | null;
  revert?: Array<{ path: string; content: string | null }>;
  pulls?: any[];
  failPoll?: boolean;
};

async function runCycle(scenario: Scenario = {}) {
  vi.resetModules();
  const state = {
    incidents: scenario.incidents ?? [],
    lastGreenSha: scenario.lastGreenSha,
    lastReportDate: scenario.lastReportDate
  };
  const calls = { events: [] as string[], lines: [] as string[], closed: [] as string[], reports: 0 };
  const github = {
    poll: vi.fn(async () => {
      if (scenario.failPoll) throw new Error('poll failed test-token');
      return { workflow_runs: scenario.runs ?? [] };
    }),
    gh: vi.fn(async (_config: unknown, path: string) => {
      if (path.includes('/actions/runs/') && path.endsWith('/jobs')) return { jobs: scenario.jobs ?? [] };
      if (path.includes('/pulls?state=open')) return scenario.pulls ?? [];
      return { workflow_runs: [] };
    }),
    runAttempt: vi.fn(async () => scenario.runAttempt ?? 0),
    rerunJob: vi.fn(async () => 202),
    latestRunJob: vi.fn(async () => scenario.latestJob ?? { id: 9, status: 'completed', conclusion: 'success' }),
    jobLog: vi.fn(async () => 'rerun log excerpt'),
    bisect: vi.fn(async () => 'culprit-sha'),
    changedSourceFiles: vi.fn(async () => ['src/app.ts']),
    createDraft: vi.fn(async () => 'https://github.com/owner/repo/pull/9'),
    closePull: vi.fn(async (_config: unknown, url: string) => { calls.closed.push(url); }),
    gateState: vi.fn(async () => scenario.gate ?? 'pass'),
    reportIssue: vi.fn(async () => { calls.reports += 1; })
  };
  const stateModule = {
    loadState: vi.fn(async () => state),
    saveState: vi.fn(async () => undefined),
    appendStateLog: vi.fn(async (_config: unknown, line: string) => {
      calls.lines.push(line);
      calls.events.push(JSON.parse(line).event);
    })
  };
  vi.doMock('../src/github.js', () => github);
  vi.doMock('../src/state.js', () => stateModule);
  vi.doMock('../src/agents.js', () => ({
    proposePatch: vi.fn(async () => scenario.patch === undefined ? [{ path: 'src/app.ts', content: 'fixed' }] : scenario.patch)
  }));
  vi.doMock('../src/triage.js', () => ({ classifyWithOmega: vi.fn(async () => 'CODE_REGRESSION') }));
  vi.doMock('../src/revert.js', () => ({ safeRevertChanges: vi.fn(async () => scenario.revert ?? []) }));
  vi.stubEnv('GITHUB_TOKEN', 'test-token');
  vi.stubEnv('TARGET_REPO', 'owner/repo');
  vi.stubEnv('STATE_REPO', 'owner/repo');
  vi.stubEnv('GITHUB_RUN_ID', 'cycle-test');
  vi.stubEnv('REPORT_TIME', scenario.reportTime ?? '99:99');
  await import('../src/index.js');
  return { state, calls, github, stateModule };
}

afterEach(() => {
  vi.doUnmock('../src/github.js');
  vi.doUnmock('../src/state.js');
  vi.doUnmock('../src/agents.js');
  vi.doUnmock('../src/triage.js');
  vi.doUnmock('../src/revert.js');
  vi.unstubAllEnvs();
  process.exitCode = 0;
});

describe('single cycle runner', () => {
  it('writes heartbeat and completion logs when there are no failures', async () => {
    const { state, calls } = await runCycle();
    expect(state.incidents).toEqual([]);
    expect(calls.events).toEqual(['heartbeat', 'cycle-complete']);
  });

  it('records a failed run and requests exactly one job rerun', async () => {
    const run = { id: 42, head_sha: 'head-sha', created_at: '2026-12-22T01:00:00Z' };
    const { state, github } = await runCycle({ runs: [run], jobs: [{ id: 7, name: 'test', conclusion: 'failure' }] });
    expect(state.incidents[0]?.status).toBe('RERUN_PENDING');
    expect(github.rerunJob).toHaveBeenCalledTimes(1);
  });

  it('marks a completed successful rerun as flaky', async () => {
    const incident: Incident = { id: '42', runId: 42, jobId: 7, jobName: 'test', status: 'RERUN_PENDING', evidence: 'failed once', confidence: 'low', attempts: 0, updatedAt: '' };
    const { state } = await runCycle({ incidents: [incident] });
    expect(state.incidents[0]).toMatchObject({ status: 'RESOLVED_FLAKY', classification: 'FLAKY', confidence: 'high' });
  });

  it('classifies a failed rerun and preserves its evidence', async () => {
    const incident: Incident = { id: '42', runId: 42, jobId: 7, jobName: 'test', status: 'RERUN_PENDING', evidence: 'failed once', confidence: 'low', attempts: 0, updatedAt: '' };
    const { state } = await runCycle({ incidents: [incident], latestJob: { id: 8, status: 'completed', conclusion: 'failure' } });
    expect(state.incidents[0]).toMatchObject({ status: 'FIXING', classification: 'CODE_REGRESSION' });
    expect(state.incidents[0]?.evidence).toContain('rerun log excerpt');
  });

  it('moves unsafe or exhausted fixes to human review', async () => {
    const exhausted: Incident = { id: '1', runId: 1, status: 'FIXING', evidence: 'failure', confidence: 'low', attempts: 3, headSha: 'head', updatedAt: '' };
    const unsafe: Incident = { id: '2', runId: 2, status: 'FIXING', evidence: 'failure', confidence: 'low', attempts: 0, headSha: 'head', updatedAt: '' };
    const { state } = await runCycle({ incidents: [exhausted, unsafe], patch: null, revert: [] });
    expect(state.incidents.map((item) => item.status)).toEqual(['NEEDS_HUMAN', 'NEEDS_HUMAN']);
  });

  it('reuses saved patch work to create a draft PR', async () => {
    const incident: Incident = { id: '42', runId: 42, status: 'PATCH_READY', evidence: 'failure', confidence: 'medium', attempts: 1, headSha: 'head', proposedChanges: [{ path: 'src/app.ts', content: 'fixed' }], updatedAt: '' };
    const { state, github } = await runCycle({ incidents: [incident], pulls: [{ html_url: 'https://github.com/owner/repo/pull/9', head: { sha: 'pr-head' } }] });
    expect(state.incidents[0]).toMatchObject({ status: 'GATE_PENDING', prUrl: 'https://github.com/owner/repo/pull/9', confidence: 'medium' });
    expect(github.createDraft).toHaveBeenCalledTimes(1);
  });

  it('marks a draft PR ready for review after its required checks pass', async () => {
    const incident: Incident = { id: '42', runId: 42, status: 'GATE_PENDING', evidence: 'failure', confidence: 'medium', attempts: 1, headSha: 'head', prUrl: 'https://github.com/owner/repo/pull/9', updatedAt: '' };
    const { state } = await runCycle({ incidents: [incident], pulls: [{ html_url: incident.prUrl, head: { sha: 'pr-head' } }] });
    expect(state.incidents[0]).toMatchObject({ status: 'READY_FOR_REVIEW', confidence: 'high' });
  });

  it('closes a draft PR when its required checks fail', async () => {
    const incident: Incident = { id: '42', runId: 42, status: 'GATE_PENDING', evidence: 'failure', confidence: 'medium', attempts: 1, headSha: 'head', prUrl: 'https://github.com/owner/repo/pull/9', updatedAt: '' };
    const { state, calls } = await runCycle({ incidents: [incident], pulls: [{ html_url: incident.prUrl, head: { sha: 'pr-head' } }], gate: 'fail' });
    expect(state.incidents[0]?.status).toBe('NEEDS_HUMAN');
    expect(calls.closed).toEqual([incident.prUrl]);
  });

  it('updates the morning report once when its configured time is reached', async () => {
    const { calls, state } = await runCycle({ reportTime: '00:00' });
    expect(calls.reports).toBe(1);
    expect(state.lastReportDate).toBeDefined();
  });

  it('records a cycle error without exposing the token', async () => {
    const { calls } = await runCycle({ failPoll: true });
    expect(calls.events).toContain('cycle-error');
    expect(process.exitCode).toBe(1);
    expect(calls.lines.join('\n')).not.toContain('test-token');
  });
});
