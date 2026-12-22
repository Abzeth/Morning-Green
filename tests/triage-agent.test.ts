import { afterEach, describe, expect, it, vi } from 'vitest';

const omega = vi.hoisted(() => ({ agent: vi.fn(() => ({})), runAgent: vi.fn() }));
vi.mock('@future-agi/omega-core', () => omega);
import { classifyWithOmega } from '../src/triage.js';

afterEach(() => {
  omega.agent.mockClear();
  omega.runAgent.mockReset();
  vi.unstubAllEnvs();
});

describe('Omega CI triage', () => {
  it('accepts a model classification', async () => {
    omega.runAgent.mockResolvedValueOnce({ content: 'INFRA' });
    await expect(classifyWithOmega('runner lost', 'fake', 'test-key')).resolves.toBe('INFRA');
    expect(process.env.OPENAI_API_KEY).toBe('test-key');
  });

  it('falls back to evidence classification for unknown and failed model replies', async () => {
    omega.runAgent.mockResolvedValueOnce({ content: 'unknown' });
    await expect(classifyWithOmega('npm package not found', 'fake', '')).resolves.toBe('DEPENDENCY');
    omega.runAgent.mockRejectedValueOnce(new Error('offline'));
    await expect(classifyWithOmega('test failed: assertion', 'fake', '')).resolves.toBe('CODE_REGRESSION');
  });
});
