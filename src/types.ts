export type Classification = 'FLAKY' | 'DEPENDENCY' | 'CODE_REGRESSION' | 'INFRA';
export type Confidence = 'low' | 'medium' | 'high';
export interface Incident { id: string; runId: number; status: string; classification?: Classification; culprit?: string; evidence: string; prUrl?: string; confidence: Confidence; attempts: number; updatedAt: string; headSha?: string; jobId?: number; startedAt?: string; }
export interface State { incidents: Incident[]; logs?: string[]; lastGreenSha?: string; lastReportDate?: string; }
export interface Config { token: string; targetRepo: string; stateRepo: string; model: string; pollMinutes: number; reportTime: string; }
