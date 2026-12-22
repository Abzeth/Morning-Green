import { agent, runAgent } from '@future-agi/omega-core';
import type { Classification } from './types.js';
export function classifyFromEvidence(text: string): Classification {
 const value = text.toLowerCase();
 if (/timeout|502|503|runner|out of disk|service unavailable/.test(value)) return 'INFRA';
 if (/lockfile|package not found|npm err|dependency|could not resolve/.test(value)) return 'DEPENDENCY';
 if (/assertion|test failed|expected .* received|type error|compile error/.test(value)) return 'CODE_REGRESSION';
 return 'FLAKY';
}
export async function classifyWithOmega(text: string, model: string, apiKey: string): Promise<Classification> {
 process.env.OPENAI_API_KEY = apiKey;
 const specialist = agent({ name: 'CI failure triage', instructions: 'Classify CI evidence as exactly one of FLAKY, DEPENDENCY, CODE_REGRESSION, INFRA. Reply with only the category.', model, temperature: 0 });
 try {
  const result = await runAgent(specialist, text);
  const answer = String(result.content).toUpperCase();
  return (['FLAKY', 'DEPENDENCY', 'CODE_REGRESSION', 'INFRA'] as const).find((kind) => answer.includes(kind)) ?? classifyFromEvidence(text);
 } catch { return classifyFromEvidence(text); }
}
