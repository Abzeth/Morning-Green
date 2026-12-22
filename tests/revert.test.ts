import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeRevertChanges } from '../src/revert.js';
const config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/state', model: 'fake', pollMinutes: 10, reportTime: '07:00' };
afterEach(() => vi.unstubAllGlobals());
describe('safe source revert', () => {
 it('restores source from the culprit parent and excludes tests', async () => {
  const fetchMock = vi.fn()
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ parents: [{ sha: 'parent' }], files: [{ filename: 'src/app.ts' }, { filename: 'tests/app.test.ts' }] }) })
   .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ content: Buffer.from('previous source').toString('base64') }) });
  vi.stubGlobal('fetch', fetchMock);
  await expect(safeRevertChanges(config, 'culprit')).resolves.toEqual([{ path: 'src/app.ts', content: 'previous source' }]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
 });
});
