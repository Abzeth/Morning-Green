import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDraft } from '../src/github.js';
import { loadState, saveState } from '../src/state.js';
import type { Config, Incident } from '../src/types.js';

const config: Config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/repo', model: 'fake', pollMinutes: 15, reportTime: '07:00' };
afterEach(() => vi.unstubAllGlobals());

describe('pull-the-plug resume', () => {
 it('resumes a saved FIXING incident after cancellation and reuses its existing PR', async () => {
  let storedState: string | undefined;
  const existingPr = { body: 'Morning Green incident: 42', html_url: 'https://github.com/owner/repo/pull/9' };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<any> => {
   const url = String(input);
   const method = init?.method ?? 'GET';
   if (url.includes('/git/refs/heads/night-shift-state')) return { ok: true, status: 200, json: async () => ({ ref: 'refs/heads/night-shift-state' }) };
   if (url.includes('/contents/state.json') && method === 'PUT') {
    const body = JSON.parse(String(init?.body));
    storedState = Buffer.from(body.content, 'base64').toString('utf8');
    return { ok: true, status: 200, json: async () => ({}) };
   }
   if (url.includes('/contents/state.json')) {
    if (!storedState) return { ok: false, status: 404, text: async () => 'missing' };
    return { ok: true, status: 200, json: async () => ({ content: Buffer.from(storedState ?? '').toString('base64'), sha: 'state-sha' }) };
   }
   if (url.includes('/pulls?state=all')) return { ok: true, status: 200, json: async () => [existingPr] };
   throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);

  const interruptedIncident: Incident = { id: '42', runId: 42, status: 'FIXING', evidence: 'rerun failed', confidence: 'medium', attempts: 1, updatedAt: '2026-12-22T00:00:00Z' };
  await saveState(config, { incidents: [interruptedIncident] });
  // Simulate runner cancellation after the PR was created but before its URL was saved.
  const resumed = await loadState(config);
  expect(resumed.incidents[0]?.status).toBe('FIXING');
  await expect(createDraft(config, '42', 'head-sha', [{ path: 'src/app.ts', content: 'fixed' }])).resolves.toBe(existingPr.html_url);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
 });
});
