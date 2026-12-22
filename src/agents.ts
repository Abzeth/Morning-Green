import { agent, runAgent } from '@future-agi/omega-core';
import type { Classification, Config } from './types.js';

export async function proposePatch(config: Config, evidence: string, files: Array<{ path: string; content: string }>): Promise<Array<{ path: string; content: string }> | null> {
  if (!process.env.LLM_API_KEY || !files.length) return null;
  process.env.OPENAI_API_KEY = process.env.LLM_API_KEY;
  const fixer = agent({
    name: 'Morning Green fixer',
    instructions: 'Inspect the CI evidence and source files. Return only JSON: {"changes":[{"path":"existing source file path","content":"complete replacement file text"}]}. Make the smallest safe fix. Do not change tests, workflows, lockfiles, or configuration. Return {"changes":[]} if unsure.',
    model: config.model,
    temperature: 0
  });
  try {
    const result = await runAgent(fixer, JSON.stringify({ evidence, files }));
    const text = String(result.content).replace(/^```(?:json)?\s*|\s*```$/g, '');
    const value = JSON.parse(text) as { changes?: Array<{ path: string; content: string }> };
    const changes = value.changes ?? [];
    if (!changes.length || changes.some((change) => !files.some((file) => file.path === change.path) || /(^|\/)(test|tests|__tests__)(\/|$)|\.(test|spec)\./i.test(change.path))) return null;
    return changes;
  } catch { return null; }
}
export async function classify(config: Config, evidence: string): Promise<Classification> {
  process.env.OPENAI_API_KEY = process.env.LLM_API_KEY ?? '';
  const triager = agent({ name: 'Morning Green triage', instructions: 'Classify the evidence as exactly FLAKY, DEPENDENCY, CODE_REGRESSION, or INFRA. Return only that label.', model: config.model, temperature: 0 });
  try {
    const answer = String((await runAgent(triager, evidence)).content).toUpperCase();
    return (['FLAKY', 'DEPENDENCY', 'CODE_REGRESSION', 'INFRA'] as const).find((label) => answer.includes(label)) ?? 'CODE_REGRESSION';
  } catch { return 'CODE_REGRESSION'; }
}
