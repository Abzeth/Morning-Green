import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendStateLog, loadState, NIGHT_SHIFT_STATE_BRANCH, saveState } from '../src/state.js';
const config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/state', model: 'fake', pollMinutes: 10, reportTime: '07:00' };
afterEach(() => vi.unstubAllGlobals());
describe('state resume', () => {
 it('loads saved JSON from the night-shift-state branch', async () => {
  const saved = { incidents: [{ id: '42', runId: 42, status: 'NEEDS_HUMAN', evidence: 'log', confidence: 'high', attempts: 1, updatedAt: 'now' }] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ content: Buffer.from(JSON.stringify(saved)).toString('base64') }) }));
  await expect(loadState(config)).resolves.toEqual(saved);
 });
 it('starts empty when no state file exists', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => 'missing' }));
  await expect(loadState(config)).resolves.toEqual({ incidents: [] });
 });
 it('writes the full state JSON to night-shift-state', async () => {
  const fetchMock = vi.fn()
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ref: 'refs/heads/night-shift-state' }) })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ sha: 'file-sha', content: Buffer.from('{}').toString('base64') }) })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
  const saved = { incidents: [{ id: '42', runId: 42, status: 'RERUN_PENDING', evidence: 'evidence', confidence: 'low' as const, attempts: 1, updatedAt: 'now' }] };
  await saveState(config, saved);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const put = fetchMock.mock.calls[2][1] as RequestInit;
  expect(put.method).toBe('PUT');
  expect(JSON.parse(String(put.body)).branch).toBe(NIGHT_SHIFT_STATE_BRANCH);
 });
 it('deduplicates retried log events by event_id', async () => {
  const line = JSON.stringify({ event_id: 'run-1:heartbeat', event: 'heartbeat' });
  const fetchMock = vi.fn()
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ref: 'refs/heads/night-shift-state' }) })
   .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'missing' })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ref: 'refs/heads/night-shift-state' }) })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ content: Buffer.from(`${line}\n`).toString('base64'), sha: 'log-sha' }) });
  vi.stubGlobal('fetch', fetchMock);
  await appendStateLog(config, line);
  await appendStateLog(config, line);
  expect(fetchMock).toHaveBeenCalledTimes(5);
 });
});
