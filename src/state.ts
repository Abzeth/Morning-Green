import type { Config, State } from './types.js';

const api = 'https://api.github.com';
export const NIGHT_SHIFT_STATE_BRANCH = 'night-shift-state';

const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28'
});

async function request(token: string, url: string, init?: RequestInit): Promise<any> {
  const response = await fetch(api + url, {
    ...init,
    headers: { ...headers(token), ...(init?.headers ?? {}) }
  });
  if (!response.ok) throw new Error(`GitHub API ${response.status}: ${await response.text()}`);
  return response.status === 204 ? undefined : response.json();
}

function contentsPath(repo: string, path: string, ref = NIGHT_SHIFT_STATE_BRANCH): string {
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  return `/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
}

async function readFile(config: Config, path: string): Promise<{ content: string; sha: string } | undefined> {
  try {
    const file = await request(config.token, contentsPath(config.stateRepo, path));
    return { content: Buffer.from(file.content, 'base64').toString('utf8'), sha: file.sha };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('GitHub API 404:')) return undefined;
    throw error;
  }
}

async function ensureStateBranch(config: Config): Promise<void> {
  const branchPath = `/repos/${config.stateRepo}/git/refs/heads/${NIGHT_SHIFT_STATE_BRANCH}`;
  try {
    await request(config.token, branchPath);
    return;
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('GitHub API 404:')) throw error;
  }
  const repo = await request(config.token, `/repos/${config.stateRepo}`);
  const defaultRef = await request(config.token, `/repos/${config.stateRepo}/git/ref/heads/${repo.default_branch}`);
  await request(config.token, `/repos/${config.stateRepo}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${NIGHT_SHIFT_STATE_BRANCH}`, sha: defaultRef.object.sha })
  });
}

export async function loadState(config: Config): Promise<State> {
  const file = await readFile(config, 'state.json');
  return file ? JSON.parse(file.content) as State : { incidents: [] };
}

export async function saveState(config: Config, state: State): Promise<void> {
  await ensureStateBranch(config);
  const existing = await readFile(config, 'state.json');
  await request(config.token, `/repos/${config.stateRepo}/contents/state.json`, {
    method: 'PUT',
    body: JSON.stringify({
      message: 'Persist Night Shift state',
      branch: NIGHT_SHIFT_STATE_BRANCH,
      content: Buffer.from(JSON.stringify(state, null, 2)).toString('base64'),
      ...(existing ? { sha: existing.sha } : {})
    })
  });
}

export async function appendStateLog(config: Config, line: string): Promise<void> {
  await ensureStateBranch(config);
  const entry = JSON.parse(line) as { event_id?: string };
  const existing = await readFile(config, 'logs/night-shift.jsonl');
  const content = existing?.content ?? '';
  if (entry.event_id && content.split('\n').some((row) => {
    if (!row) return false;
    try { return (JSON.parse(row) as { event_id?: string }).event_id === entry.event_id; }
    catch { return false; }
  })) return;
  await request(config.token, `/repos/${config.stateRepo}/contents/logs/night-shift.jsonl`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `Append Night Shift log ${entry.event_id ?? new Date().toISOString()}`,
      branch: NIGHT_SHIFT_STATE_BRANCH,
      content: Buffer.from(`${content}${content && !content.endsWith('\n') ? '\n' : ''}${line}\n`).toString('base64'),
      ...(existing ? { sha: existing.sha } : {})
    })
  });
}
