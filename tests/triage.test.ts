import { describe, expect, it } from 'vitest';
import { classifyFromEvidence } from '../src/triage.js';
describe('triage', () => {
 it('classifies infrastructure', () => expect(classifyFromEvidence('runner timeout 503')).toBe('INFRA'));
 it('classifies dependencies', () => expect(classifyFromEvidence('npm ERR package not found')).toBe('DEPENDENCY'));
 it('classifies code failures', () => expect(classifyFromEvidence('assertion failed expected true received false')).toBe('CODE_REGRESSION'));
 it('falls back to flaky', () => expect(classifyFromEvidence('connection reset')).toBe('FLAKY'));
});
