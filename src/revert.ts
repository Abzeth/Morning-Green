import { gh } from './github.js';
import type { Config } from './types.js';
export async function safeRevertChanges(config: Config, culpritSha: string): Promise<Array<{ path: string; content: string | null }>> {
 const commit = await gh(config, `/repos/${config.targetRepo}/commits/${culpritSha}`);
 const parent = commit.parents?.[0]?.sha;
 if (!parent) return [];
 const changes: Array<{ path: string; content: string | null }> = [];
 for (const file of commit.files ?? []) {
  const path = String(file.filename ?? '');
  const lower = path.toLowerCase();
  const parts = lower.split('/');
  const name = parts.at(-1) ?? '';
  if (parts.some((part) => ['test', 'tests', '__tests__'].includes(part)) || name.includes('.test.') || name.includes('.spec.') || name.startsWith('test.') || !['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].some((ext) => name.endsWith(ext))) continue;
  try {
   const prior = await gh(config, `/repos/${config.targetRepo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${parent}`);
   changes.push({ path, content: Buffer.from(prior.content, 'base64').toString() });
  } catch (error) {
   if (error instanceof Error && error.message.startsWith('GitHub API 404:')) changes.push({ path, content: null });
   else throw error;
  }
 }
 return changes;
}
