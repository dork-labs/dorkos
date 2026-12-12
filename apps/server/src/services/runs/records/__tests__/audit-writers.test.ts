/**
 * The audit-side writers' own rules (C13-4): a computer's audit row names an
 * action from a closed list, with its one operation and no change (S7); Activity
 * text from another computer has its unshown characters dropped, while this
 * Mac's keeps today's text (S8); and an
 * advisor's Activity label is the space's registered advisor, never the
 * record's word (S-A).
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { writeActivity, writeToolUse } from '../audit.js';
import { RecordWriterNotReadyError, type RecordPorts } from '../ports.js';

const LOCAL = { local: true };
const REMOTE = { local: false };
const by = { actor: { kind: 'runtime', runtime: 'claude-code' }, at: 1 } as const;

/** A `tool_use` audit row with the given action and target. */
function auditRow(
  action: string,
  target: { type: string; id: string; name?: string } | null,
  summary = 'Removed approvals passkeys'
): ComputerRecordOf<'tool_use'> {
  return {
    kind: 'tool_use',
    ...by,
    entry: { via: 'audit', action, operation: 'remove', target, outcome: 'ok', summary },
  };
}

/** An `activity` line by DorkOS or an advisor. */
function line(fields: Partial<ComputerRecordOf<'activity'>> = {}): ComputerRecordOf<'activity'> {
  return {
    kind: 'activity',
    ...by,
    by: 'dorkos',
    category: 'system',
    eventType: 'repo_config.paused',
    summary: 'Paused repo hooks in demo.',
    ...fields,
  };
}

describe('a computer’s audit row (S7)', () => {
  it('names only an action on the closed list, with a target that action may name', () => {
    const audit = vi.fn(() => true);
    const pin = { type: 'session-relay', id: 'this-computer' };
    expect(writeToolUse(auditRow('relay.passkey.removed-stale', pin), { audit })).toBe(true);
    expect(writeToolUse(auditRow('config.changed', pin), { audit })).toBe(false);
    const grant = { type: 'agent', id: 'agent-demo' };
    expect(writeToolUse(auditRow('relay.passkey.removed-stale', grant), { audit })).toBe(false);
    expect(
      writeToolUse(auditRow('local_browser.profiles.root_not_directory', null), { audit })
    ).toBe(true);
    expect(audit).toHaveBeenCalledTimes(2);
  });

  it('names the action’s one operation, and carries no change', () => {
    const audit = vi.fn(() => true);
    const pin = { type: 'session-relay', id: 'this-computer' };
    const row = auditRow('relay.passkey.removed-stale', pin);
    const asGrant = { ...row, entry: { ...row.entry, operation: 'auth' as const } };
    expect(writeToolUse(asGrant, { audit })).toBe(false);
    const change = [{ field: 'role', before: 'member', after: 'admin' }];
    const withChange = { ...row, entry: { ...row.entry, change } };
    expect(writeToolUse(withChange, { audit })).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('a computer’s Activity line (S8, S-A)', () => {
  it('drops unshown characters from another computer’s summary and label only', () => {
    const emit = vi.fn(async (_event: unknown) => undefined);
    const ports: RecordPorts = { activity: { emit } as never };
    const record = line({ summary: 'Paused\u202E hooks', resourceLabel: 'x\u0000y' });
    expect(writeActivity(record, ports, LOCAL)).toBe(true);
    expect(writeActivity(record, ports, REMOTE)).toBe(true);
    expect(emit.mock.calls[0]![0]).toMatchObject({ summary: 'Paused\u202E hooks' });
    expect(emit.mock.calls[1]![0]).toMatchObject({ summary: 'Paused hooks', resourceLabel: 'xy' });
    expect(writeActivity(line({ summary: '\u2066\u2069' }), ports, REMOTE)).toBe(false);
  });

  it('labels an advisor by the space’s registered advisor, never by the record', () => {
    const emit = vi.fn(async (_event: unknown) => undefined);
    const advisor = vi.fn((): string | undefined => 'ext.advisor');
    const ports: RecordPorts = { activity: { emit } as never, advisor };
    expect(writeActivity(line({ by: 'advisor', advisorId: 'ext.advisor' }), ports, LOCAL)).toBe(
      true
    );
    expect(writeActivity(line({ by: 'advisor' }), ports, LOCAL)).toBe(true);
    expect(writeActivity(line({ by: 'advisor', advisorId: 'Your bank' }), ports, LOCAL)).toBe(
      false
    );
    expect(writeActivity(line({ by: 'advisor' }), ports, REMOTE)).toBe(false);
    advisor.mockReturnValue(undefined);
    expect(writeActivity(line({ by: 'advisor', advisorId: 'ext.advisor' }), ports, LOCAL)).toBe(
      false
    );
    expect(emit.mock.calls.map(([event]) => (event as { actorLabel: string }).actorLabel)).toEqual([
      'ext.advisor',
      'Account advisor',
    ]);
  });

  it('fails loudly when an advisor is named and no advisor port is registered', () => {
    const ports: RecordPorts = { activity: { emit: async () => undefined } as never };
    expect(() =>
      writeActivity(line({ by: 'advisor', advisorId: 'ext.advisor' }), ports, LOCAL)
    ).toThrow(RecordWriterNotReadyError);
  });
});
