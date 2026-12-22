import { afterEach, describe, expect, it, vi } from 'vitest';
import { bisect, changedSourceFiles, closePull, createDraft, gateState, gh, jobLog, jobState, latestRunJob, poll, reportIssue, rerunJob, runAttempt } from '../src/github.js';
import type { Config } from '../src/types.js';

const config: Config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/state', model: 'fake', pollMinutes: 15, reportTime: '07:00' };
const response = (data: any, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => String(data) });
afterEach(() => vi.unstubAllGlobals());

describe('GitHub API operations', () => {
  it('sets authentication headers, handles 204, and surfaces API errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response({ ok: true })).mockResolvedValueOnce(response({}, 204)).mockResolvedValueOnce(response('bad request', 403));
    vi.stubGlobal('fetch', fetchMock);
    await expect(gh(config, '/ok')).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer token', Accept: 'application/vnd.github+json' });
    await expect(gh(config, '/empty')).resolves.toBeUndefined();
    await expect(gh(config, '/error')).rejects.toThrow('GitHub API 403');
  });

  it('polls failures, requests job reruns, reads job states, and bounds log excerpts', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ workflow_runs: [] }))
      .mockResolvedValueOnce(response({}, 201))
      .mockResolvedValueOnce(response('log'.repeat(5000)))
      .mockResolvedValueOnce(response({ conclusion: null, status: 'in_progress' }))
      .mockResolvedValueOnce(response({ conclusion: 'failure' }))
      .mockResolvedValueOnce(response({ run_attempt: 3 }))
      .mockResolvedValueOnce(response({ jobs: [{ name: 'build', id: 4 }, { name: 'test', id: 5 }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(poll(config)).resolves.toEqual({ workflow_runs: [] });
    await expect(rerunJob(config, 5)).resolves.toBe(201);
    await expect(jobLog(config, 5)).resolves.toHaveLength(12000);
    await expect(jobState(config, 5)).resolves.toBe('in_progress');
    await expect(jobState(config, 6)).resolves.toBe('failure');
    await expect(runAttempt(config, 5)).resolves.toBe(3);
    await expect(latestRunJob(config, 5, 'test')).resolves.toEqual({ name: 'test', id: 5 });
  });

  it('returns a clear message when a job log cannot be retrieved', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response('missing', 404)));
    await expect(jobLog(config, 8)).resolves.toContain('HTTP 404');
  });

  it('reads only bounded source files and skips tests and unsupported blobs', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ files: [
        { filename: 'src/app.ts' }, { filename: 'tests/app.test.ts' }, { filename: 'docs/readme.md' }, { filename: 'src/binary.js' }
      ] }))
      .mockResolvedValueOnce(response({ content: Buffer.from('source').toString('base64') }))
      .mockResolvedValueOnce(response('not found', 404));
    vi.stubGlobal('fetch', fetchMock);
    await expect(changedSourceFiles(config, 'sha')).resolves.toEqual([{ path: 'src/app.ts', content: 'source' }]);
  });

  it('creates an idempotent draft from a source-only patch on a feature branch', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes('/pulls?state=all')) return response([]);
      if (url.includes('/pulls?state=open')) return response([]);
      if (url.includes('/git/ref/heads/')) return response('missing branch', 404);
      if (url.endsWith('/git/refs')) return response({});
      if (url.endsWith('/git/blobs')) return response({ sha: 'blob-sha' });
      if (url.endsWith('/git/commits/parent')) return response({ tree: { sha: 'base-tree' } });
      if (url.endsWith('/git/trees')) return response({ sha: 'tree-sha' });
      if (url.endsWith('/git/commits')) return response({ sha: 'commit-sha' });
      if (url.includes('/git/refs/heads/')) return response({});
      if (url.endsWith('/pulls')) return response({ html_url: 'https://github.com/owner/repo/pull/10' });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(createDraft(config, '42', 'parent', [{ path: 'src/app.ts', content: 'fixed' }, { path: 'src/old.ts', content: null }])).resolves.toBe('https://github.com/owner/repo/pull/10');
    const prRequest = calls.find((call) => call.url.endsWith('/pulls') && call.init?.method === 'POST');
    expect(JSON.parse(String(prRequest?.init?.body))).toMatchObject({ draft: true, base: 'main', head: 'morning-green/42' });
    const treeCall = calls.find((call) => call.url.endsWith('/git/trees'));
    expect(String(treeCall?.init?.body)).toContain('"sha":null');
  });

  it('rejects unsafe patches and respects the open PR limit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(Array.from({ length: 5 }, () => ({}))));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createDraft(config, '42', 'sha', [{ path: 'src/app.ts', content: 'fix' }])).rejects.toThrow('Open PR safety limit');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([])));
    await expect(createDraft(config, '42', 'sha', [{ path: 'tests/app.test.ts', content: 'fix' }])).rejects.toThrow('Unsafe or empty patch');
    await expect(createDraft(config, '42', 'sha', [])).rejects.toThrow('Unsafe or empty patch');
  });

  it('distinguishes pending, passing, and failing check gates', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ check_runs: [] }))
      .mockResolvedValueOnce(response({ check_runs: [{ name: 'test', status: 'in_progress' }] }))
      .mockResolvedValueOnce(response({ check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }))
      .mockResolvedValueOnce(response({ check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }, { name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'success' }] }))
      .mockResolvedValueOnce(response({ check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }, { name: 'SonarCloud', status: 'completed', conclusion: 'success' }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(gateState(config, 'sha')).resolves.toBe('pending');
    await expect(gateState(config, 'sha')).resolves.toBe('pending');
    await expect(gateState(config, 'sha')).resolves.toBe('fail');
    await expect(gateState(config, 'sha')).resolves.toBe('pass');
    await expect(gateState(config, 'sha')).resolves.toBe('fail');
  });

  it('closes only valid pull request URLs and updates or creates the daily issue', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response([{ title: 'Morning Green report – 2026-12-22', number: 11 }]))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response({}));
    vi.stubGlobal('fetch', fetchMock);
    await closePull(config, 'https://github.com/owner/repo/pull/9');
    await closePull(config, 'not-a-pr-url');
    await reportIssue(config, '2026-12-22', 'updated body');
    await reportIssue(config, '2026-12-23', 'new body');
    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['PATCH', 'GET', 'PATCH', 'GET', 'POST']);
  });

  it('bisects failed and successful history and falls back when history is incomplete', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ commits: [{ sha: 'a' }, { sha: 'b' }, { sha: 'c' }] }))
      .mockResolvedValueOnce(response({ workflow_runs: [{ status: 'completed', conclusion: 'failure' }] }))
      .mockResolvedValueOnce(response({ workflow_runs: [{ status: 'completed', conclusion: 'success' }] }))
      .mockResolvedValueOnce(response({ commits: [] }))
      .mockResolvedValueOnce(response({ commits: [{ sha: 'a' }, { sha: 'b' }] }))
      .mockResolvedValueOnce(response({ workflow_runs: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(bisect(config, 'good', 'bad')).resolves.toBe('b');
    await expect(bisect(config, 'good', 'bad')).resolves.toBe('bad');
  });
});
