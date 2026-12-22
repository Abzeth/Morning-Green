import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDraft, hasIncidentPullRequest } from '../src/github.js';
const config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/state', model: 'fake', pollMinutes: 10, reportTime: '07:00' };
afterEach(() => vi.unstubAllGlobals());
describe('duplicate pull request protection', () => {
 it('detects an existing incident pull request', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [{ body: 'Morning Green incident: 42' }] }));
  await expect(hasIncidentPullRequest(config, '42')).resolves.toBe(true);
 });
 it('returns false when no pull request matches', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [{ body: 'other work' }] }));
  await expect(hasIncidentPullRequest(config, '42')).resolves.toBe(false);
 });
 it('reuses an incident PR without creating another branch or PR', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [{ body: 'Morning Green incident: 42', html_url: 'https://github.com/owner/repo/pull/5' }] });
  vi.stubGlobal('fetch', fetchMock);
  await expect(createDraft(config, '42', 'sha', [{ path: 'src/app.ts', content: 'fix' }])).resolves.toBe('https://github.com/owner/repo/pull/5');
  expect(fetchMock).toHaveBeenCalledTimes(2);
 });
});
