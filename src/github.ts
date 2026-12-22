import type { Config } from './types.js';
const root = 'https://api.github.com';
function isTestPath(path: string): boolean { const lower = path.toLowerCase(); const parts = lower.split('/'); const file = parts.at(-1) ?? ''; return parts.some((part) => part === 'test' || part === 'tests' || part === '__tests__') || file.includes('.test.') || file.includes('.spec.') || file.startsWith('test.'); }
function isSourcePath(path: string): boolean { return ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].some((ext) => path.toLowerCase().endsWith(ext)); }
export async function gh(c: Config, path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(root + path, { ...init, headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(init?.headers ?? {}) } });
  if (!response.ok) throw new Error(`GitHub API ${response.status}: ${await response.text()}`);
  return response.status === 204 ? undefined : response.json();
}
export function poll(c: Config) { return gh(c, `/repos/${c.targetRepo}/actions/runs?branch=main&status=failure&per_page=30`); }
export async function rerunJob(c: Config, jobId: number): Promise<number> {
  const response = await fetch(`${root}/repos/${c.targetRepo}/actions/jobs/${jobId}/rerun`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json' } });
  return response.status;
}
export async function hasIncidentPullRequest(c: Config, incidentId: string): Promise<boolean> {
  const pulls = await gh(c, `/repos/${c.targetRepo}/pulls?state=all&per_page=100`);
  return pulls.some((pull: any) => pull.body?.includes(`Morning Green incident: ${incidentId}`));
}
export async function jobLog(c: Config, jobId: number): Promise<string> {
  const response = await fetch(`${root}/repos/${c.targetRepo}/actions/jobs/${jobId}/logs`, { headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json' }, redirect: 'follow' });
  if (!response.ok) return `Could not retrieve job log (HTTP ${response.status}).`;
  return (await response.text()).slice(-12000);
}
export async function jobState(c: Config, jobId: number): Promise<string | undefined> {
  const job = await gh(c, `/repos/${c.targetRepo}/actions/jobs/${jobId}`);
  return job.conclusion ?? job.status;
}
export async function runAttempt(c: Config, runId: number): Promise<number> {
  const run = await gh(c, `/repos/${c.targetRepo}/actions/runs/${runId}`);
  return Number(run.run_attempt ?? 1);
}
export async function latestRunJob(c: Config, runId: number, jobName: string): Promise<any | undefined> {
  const result = await gh(c, `/repos/${c.targetRepo}/actions/runs/${runId}/jobs?filter=latest`);
  return result.jobs?.find((job: any) => job.name === jobName);
}
export async function changedSourceFiles(c: Config, sha: string): Promise<Array<{ path: string; content: string }>> {
  const commit = await gh(c, `/repos/${c.targetRepo}/commits/${sha}`);
  const files = (commit.files ?? []).filter((file: any) => file.filename && isSourcePath(file.filename) && !isTestPath(file.filename)).slice(0, 6);
  const result: Array<{ path: string; content: string }> = [];
  for (const file of files) {
    try { const blob = await gh(c, `/repos/${c.targetRepo}/contents/${file.filename.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`); result.push({ path: file.filename, content: Buffer.from(blob.content, 'base64').toString().slice(0, 12000) }); } catch { /* unsupported/binary source */ }
  }
  return result;
}
export async function createDraft(c: Config, incidentId: string, baseSha: string, changes: Array<{ path: string; content: string | null }>): Promise<string> {
  if (await hasIncidentPullRequest(c, incidentId)) {
    const pulls = await gh(c, `/repos/${c.targetRepo}/pulls?state=all&per_page=100`);
    return pulls.find((pull: any) => pull.body?.includes(`Morning Green incident: ${incidentId}`))?.html_url ?? '';
  }
  const open = await gh(c, `/repos/${c.targetRepo}/pulls?state=open&per_page=100`);
  if (open.length >= 5) throw new Error('Open PR safety limit reached');
  if (!changes.length || changes.some((change) => isTestPath(change.path) || !isSourcePath(change.path))) throw new Error('Unsafe or empty patch refused');
  const branch = `morning-green/${incidentId}`;
  let parentSha = baseSha;
  try { parentSha = (await gh(c, `/repos/${c.targetRepo}/git/ref/heads/${branch}`)).object.sha; }
  catch { await gh(c, `/repos/${c.targetRepo}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }) }); }
  const treeItems = [];
  for (const change of changes) {
    if (change.content === null) treeItems.push({ path: change.path, mode: '100644', type: 'blob', sha: null });
    else {
      const blob = await gh(c, `/repos/${c.targetRepo}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: change.content, encoding: 'utf-8' }) });
      treeItems.push({ path: change.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
  }
  const tree = await gh(c, `/repos/${c.targetRepo}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: (await gh(c, `/repos/${c.targetRepo}/git/commits/${parentSha}`)).tree.sha, tree: treeItems }) });
  const commit = await gh(c, `/repos/${c.targetRepo}/git/commits`, { method: 'POST', body: JSON.stringify({ message: `Morning Green fix for ${incidentId}`, tree: tree.sha, parents: [parentSha] }) });
  await gh(c, `/repos/${c.targetRepo}/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });
  const pr = await gh(c, `/repos/${c.targetRepo}/pulls`, { method: 'POST', body: JSON.stringify({ title: `Morning Green: repair incident ${incidentId}`, head: branch, base: 'main', draft: true, body: `Automated minimal fix proposal.\n\nMorning Green incident: ${incidentId}` }) });
  return pr.html_url;
}
export async function gateState(c: Config, sha: string): Promise<'pending' | 'pass' | 'fail'> {
  const result = await gh(c, `/repos/${c.targetRepo}/commits/${sha}/check-runs?per_page=100`);
  const checks = result.check_runs ?? [];
  if (!checks.length || checks.some((item: any) => item.status !== 'completed')) return 'pending';
  const sonar = checks.filter((item: any) => /sonar/i.test(item.name));
  if (checks.some((item: any) => item.conclusion !== 'success') || !sonar.length || sonar.some((item: any) => item.conclusion !== 'success')) return 'fail';
  return 'pass';
}
export async function closePull(c: Config, prUrl: string): Promise<void> {
  const number = Number(prUrl.split('/pull/')[1]?.split('/')[0]);
  if (number) await gh(c, `/repos/${c.targetRepo}/pulls/${number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
}
export async function reportIssue(c: Config, date: string, body: string): Promise<void> {
  const title = `Morning Green report – ${date}`;
  const issues = await gh(c, `/repos/${c.targetRepo}/issues?state=all&per_page=100`);
  const existing = issues.find((issue: any) => issue.title === title && !issue.pull_request);
  if (existing) await gh(c, `/repos/${c.targetRepo}/issues/${existing.number}`, { method: 'PATCH', body: JSON.stringify({ body }) });
  else await gh(c, `/repos/${c.targetRepo}/issues`, { method: 'POST', body: JSON.stringify({ title, body }) });
}
export async function bisect(c: Config, goodSha: string, badSha: string): Promise<string> {
  const compared = await gh(c, `/repos/${c.targetRepo}/compare/${goodSha}...${badSha}`);
  const commits: any[] = compared.commits ?? [];
  if (!commits.length) return badSha;
  let low = 0;
  let high = commits.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const runs = await gh(c, `/repos/${c.targetRepo}/actions/runs?branch=main&head_sha=${commits[mid].sha}&per_page=20`);
    const run = runs.workflow_runs?.find((item: any) => item.status === 'completed');
    if (run?.conclusion === 'failure') high = mid;
    else if (run?.conclusion === 'success') low = mid + 1;
    else return badSha;
  }
  return commits[low].sha;
}
