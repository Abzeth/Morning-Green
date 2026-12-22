export type Classification = 'FLAKY' | 'DEPENDENCY' | 'CODE_REGRESSION' | 'INFRA';
export type Confidence = 'low' | 'medium' | 'high';
export interface Incident { id: string; runId: number; status: string; classification?: Classification; culprit?: string; evidence: string; prUrl?: string; confidence: Confidence; attempts: number; updatedAt: string; headSha?: string; jobId?: number; jobName?: string; rerunAttempt?: number; proposedChanges?: Array<{ path: string; content: string | null }>; }
export interface State { incidents: Incident[]; lastGreenSha?: string; lastReportDate?: string; }
export interface Config { token: string; targetRepo: string; stateRepo: string; model: string; pollMinutes: number; reportTime: string; }
