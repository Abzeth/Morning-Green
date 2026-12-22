import type { Config, State } from './types.js';
const api = 'https://api.github.com';
const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
async function request(token: string, url: string, init?: RequestInit): Promise<any> {
 const response = await fetch(api + url, { ...init, headers: { ...headers(token), ...(init?.headers ?? {}) } });
 if (!response.ok) throw new Error(`GitHub API ${response.status}: ${await response.text()}`);
 return response.status === 204 ? undefined : response.json();
}
export async function loadState(config: Config): Promise<State> {
 try { const file = await request(config.token, `/repos/${config.stateRepo}/contents/state.json?ref=agent-state`); return JSON.parse(Buffer.from(file.content, 'base64').toString()) as State; }
 catch (error) { if (error instanceof Error && error.message.startsWith('GitHub API 404:')) return { incidents: [] }; throw error; }
}
export async function saveState(config: Config, state: State): Promise<void> {
 const branchPath = `/repos/${config.stateRepo}/git/refs/heads/agent-state`;
 try { await request(config.token, branchPath); }
 catch {
  const repo = await request(config.token, `/repos/${config.stateRepo}`);
  const defaultRef = await request(config.token, `/repos/${config.stateRepo}/git/ref/heads/${repo.default_branch}`);
  await request(config.token, `/repos/${config.stateRepo}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: 'refs/heads/agent-state', sha: defaultRef.object.sha }) });
 }
 let sha: string | undefined;
 try { sha = (await request(config.token, `/repos/${config.stateRepo}/contents/state.json?ref=agent-state`)).sha; } catch { /* create on first save */ }
 await request(config.token, `/repos/${config.stateRepo}/contents/state.json`, { method: 'PUT', body: JSON.stringify({ message: 'Persist Morning Green state', branch: 'agent-state', content: Buffer.from(JSON.stringify(state, null, 2)).toString('base64'), ...(sha ? { sha } : {}) }) });
}
