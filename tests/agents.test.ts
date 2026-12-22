import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/types.js';

const omega = vi.hoisted(() => ({ agent: vi.fn(() => ({})), runAgent: vi.fn() }));
vi.mock('@future-agi/omega-core', () => omega);
import { classify, proposePatch } from '../src/agents.js';

const config: Config = { token: 'token', targetRepo: 'owner/repo', stateRepo: 'owner/state', model: 'fake', pollMinutes: 15, reportTime: '07:00' };
const files = [{ path: 'src/app.ts', content: 'export const value = 1;' }];
afterEach(() => {
  omega.agent.mockClear();
  omega.runAgent.mockReset();
  vi.unstubAllEnvs();
});

describe('Omega agents', () => {
  it('does not propose a patch without a key or source files', async () => {
    vi.stubEnv('LLM_API_KEY', '');
    await expect(proposePatch(config, 'evidence', files)).resolves.toBeNull();
    vi.stubEnv('LLM_API_KEY', 'test-key');
    await expect(proposePatch(config, 'evidence', [])).resolves.toBeNull();
  });

  it('accepts only proposed changes to existing source files', async () => {
    vi.stubEnv('LLM_API_KEY', 'test-key');
    omega.runAgent.mockResolvedValueOnce({ content: '```json\n{"changes":[{"path":"src/app.ts","content":"fixed"}]}\n```' });
    await expect(proposePatch(config, 'evidence', files)).resolves.toEqual([{ path: 'src/app.ts', content: 'fixed' }]);
    expect(process.env.OPENAI_API_KEY).toBe('test-key');
    omega.runAgent.mockResolvedValueOnce({ content: '{"changes":[{"path":"tests/app.test.ts","content":"bad"}]}' });
    await expect(proposePatch(config, 'evidence', files)).resolves.toBeNull();
    omega.runAgent.mockResolvedValueOnce({ content: '{not json' });
    await expect(proposePatch(config, 'evidence', files)).resolves.toBeNull();
    omega.runAgent.mockRejectedValueOnce(new Error('offline'));
    await expect(proposePatch(config, 'evidence', files)).resolves.toBeNull();
  });

  it('returns a valid triage label and safely falls back on unknown or failed replies', async () => {
    omega.runAgent.mockResolvedValueOnce({ content: 'DEPENDENCY' });
    await expect(classify(config, 'missing package')).resolves.toBe('DEPENDENCY');
    omega.runAgent.mockResolvedValueOnce({ content: 'uncertain' });
    await expect(classify(config, 'uncertain')).resolves.toBe('CODE_REGRESSION');
    omega.runAgent.mockRejectedValueOnce(new Error('offline'));
    await expect(classify(config, 'offline')).resolves.toBe('CODE_REGRESSION');
  });
});
