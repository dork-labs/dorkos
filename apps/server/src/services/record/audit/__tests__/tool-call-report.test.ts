/**
 * The tool call slot (step W14-6): today's row on a Mac, and the same row kept
 * here whenever the computer's half did not send it, so no call goes unrecorded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { resetAuditTrail } from '../audit-trail.js';
import { setToolCallReporter, writeToolCallRow } from '../tool-call-report.js';
import { setUpAuditTrail, toolRows } from './tool-use-harness.js';

const CALL = {
  runtime: 'codex',
  sessionId: 'chat-1',
  toolCallId: 'c-1',
  name: 'shell',
  input: '{}',
};
const ROW = {
  action: 'runtime.tool_used',
  operation: 'execute',
  outcome: 'ok',
  summary: 'Used shell',
} as const;

afterEach(() => {
  setToolCallReporter(undefined);
  resetAuditTrail();
});

describe('the tool call slot', () => {
  it('writes today’s row when nothing is installed', () => {
    const db = setUpAuditTrail();
    writeToolCallRow(CALL, ROW);
    expect(toolRows(db)).toHaveLength(1);
  });

  it('writes no row here once the computer’s half sent it', () => {
    const db = setUpAuditTrail();
    setToolCallReporter(() => true);
    writeToolCallRow(CALL, ROW);
    expect(toolRows(db)).toHaveLength(0);
  });

  it('keeps the row here when the computer’s half could not send it (no live run)', () => {
    const db = setUpAuditTrail();
    setToolCallReporter(() => false);
    writeToolCallRow(CALL, ROW);
    expect(toolRows(db)).toHaveLength(1);
  });
});
