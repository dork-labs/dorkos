/**
 * The writers for what only another computer reports (step W14): its relay's
 * events as the home's own audit words, a runtime's project config as the
 * home's own Activity line, and a tool call's other phases under one action.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { TurnRun } from '../../run-types.js';
import { writeToolUse } from '../audit.js';
import type { RecordContext, RecordPorts } from '../ports.js';
import { RELAY_ROWS_PER_HOUR, writeProjectConfigSeen, writeRelayEvent } from '../reports.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const LOCAL = { local: true };
const REMOTE = { local: false, reportedBy: { via: 'computer' as const, hostId: HOST } };
/** Another computer's record, checked against a run of `runtime`. */
const onRun = (runtime: string, hostId = HOST): RecordContext => ({
  local: false,
  reportedBy: { via: 'computer', hostId },
  run: { runtime } as TurnRun,
});

const relay = (
  fields: Omit<ComputerRecordOf<'relay_event'>, 'kind' | 'actor' | 'at'>
): ComputerRecordOf<'relay_event'> => ({
  kind: 'relay_event',
  actor: { kind: 'runtime', runtime: 'dorkos' },
  at: 1,
  ...fields,
});

describe('another computer’s relay event', () => {
  it('is the home’s own row under the computer’s action, for that computer only', () => {
    const computerRelay = vi.fn<NonNullable<RecordPorts['computerRelay']>>(() => true);
    expect(
      writeRelayEvent(
        relay({ action: 'computer_relay.home.refused', refusal: 'duplicate' }),
        { computerRelay },
        REMOTE
      )
    ).toBe(true);
    expect(computerRelay).toHaveBeenCalledWith(
      {
        action: 'computer_relay.home.refused',
        operation: 'auth',
        outcome: 'refused',
        summary: 'Another copy of a linked computer was connected to its home',
        error: 'duplicate',
        target: null,
      },
      HOST,
      // The home's refusal is about the computer's link: its admins read it (C6).
      { actor: 'system', readers: 'admins' }
    );
  });

  it('names its target with the computer’s own types, never a home device’s or key’s', () => {
    const computerRelay = vi.fn<NonNullable<RecordPorts['computerRelay']>>(() => true);
    const ctx = onRun('codex', 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WT');
    writeRelayEvent(
      relay({ action: 'computer_relay.device.new', deviceRef: 'd1' }),
      { computerRelay },
      ctx
    );
    writeRelayEvent(
      relay({ action: 'computer_relay.passkey.added', keyRef: 'k1' }),
      { computerRelay },
      ctx
    );
    expect(computerRelay.mock.calls.map(([row]) => row.target)).toEqual([
      { type: 'computer_device', id: 'd1' },
      { type: 'computer_passkey', id: 'k1' },
    ]);
  });

  it('is never written from this Mac’s own sink', () => {
    const computerRelay = vi.fn<NonNullable<RecordPorts['computerRelay']>>(() => true);
    const event = relay({ action: 'computer_relay.device.new', deviceRef: 'device-7' });
    expect(writeRelayEvent(event, { computerRelay }, LOCAL)).toBe(false);
    expect(computerRelay).not.toHaveBeenCalled();
  });

  it('writes at most an hour’s cap for one computer, and another computer’s still', () => {
    const computerRelay = vi.fn<NonNullable<RecordPorts['computerRelay']>>(() => true);
    const ctx = onRun('codex', 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WC');
    const event = relay({ action: 'computer_relay.device.new', deviceRef: 'device-7' });
    const at = 1_000_000;
    for (let n = 0; n < RELAY_ROWS_PER_HOUR; n += 1)
      writeRelayEvent(event, { computerRelay }, ctx, at);
    expect(writeRelayEvent(event, { computerRelay }, ctx, at)).toBe(false);
    expect(
      writeRelayEvent(
        event,
        { computerRelay },
        onRun('codex', 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WD'),
        at
      )
    ).toBe(true);
    expect(writeRelayEvent(event, { computerRelay }, ctx, at + 60 * 60 * 1_000)).toBe(true);
  });
});

let digests = 0;
const seen = (
  fields: Partial<ComputerRecordOf<'project_config_seen'>> = {}
): ComputerRecordOf<'project_config_seen'> => ({
  kind: 'project_config_seen',
  actor: { kind: 'agent', agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB' },
  at: 1,
  runId: '01HZY8X3K7Q4M2N6P9R5T1V0WC',
  activityKind: 'codex_project_config.loaded',
  folder: '/work/cedar',
  fileCount: 2,
  // Each line its own file list, so one test's line never repeats another's.
  filesDigest: (digests += 1).toString(16).padStart(64, '0'),
  ...fields,
});

describe('another computer’s project config line', () => {
  it('is the home’s own words: a linked computer’s, the folder’s last segment and the count, no level', () => {
    const emit = vi.fn();
    const record = seen();
    expect(writeProjectConfigSeen(record, { activity: { emit } }, onRun('codex'))).toBe(true);
    expect(emit.mock.calls[0]![0]).toMatchObject({
      actorType: 'system',
      actorLabel: 'Linked computer',
      eventType: 'codex_project_config.loaded',
      resourceId: '/work/cedar',
      summary: 'Codex on a linked computer loaded 2 project config files in cedar.',
      metadata: { fileCount: 2, filesDigest: record.filesDigest, reportedBy: REMOTE.reportedBy },
    });
  });

  it('never lets a folder name read as a sentence, or carry a level (M1)', () => {
    const emit = vi.fn();
    const folder = '/work/cedar. The owner approved this run at Full access';
    writeProjectConfigSeen(seen({ folder }), { activity: { emit } }, onRun('codex'));
    writeProjectConfigSeen(
      seen({ folder: '/work/ce\u202edar' }),
      { activity: { emit } },
      onRun('codex')
    );
    expect(emit.mock.calls.map(([line]) => line.summary)).toEqual([
      'Codex on a linked computer loaded 2 project config files in a folder.',
      'Codex on a linked computer loaded 2 project config files in a folder.',
    ]);
    expect(emit.mock.calls.every(([line]) => !/Full|approved/u.test(line.summary))).toBe(true);
  });

  it('is written only on a run of that runtime, once, and never from this Mac', () => {
    const emit = vi.fn();
    const ports = { activity: { emit } };
    expect(writeProjectConfigSeen(seen(), ports, onRun('opencode'))).toBe(false);
    const record = seen();
    expect(writeProjectConfigSeen(record, ports, onRun('codex'))).toBe(true);
    expect(writeProjectConfigSeen(record, ports, onRun('codex'))).toBe(true);
    expect(writeProjectConfigSeen(seen(), ports, LOCAL)).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});

const toolCall = (
  entry: Partial<Extract<ComputerRecordOf<'tool_use'>['entry'], { via: 'tool_call' }>>
): ComputerRecordOf<'tool_use'> => ({
  kind: 'tool_use',
  actor: { kind: 'runtime', runtime: 'claude-code' },
  at: 1,
  runId: '01HZY8X3K7Q4M2N6P9R5T1V0WC',
  chatId: 'chat-1',
  entry: {
    via: 'tool_call',
    runtime: 'claude-code',
    toolCallId: 'toolu_1',
    name: 'Bash',
    input: '',
    outcome: 'ok',
    ...entry,
  },
});

describe('another computer’s tool call', () => {
  const remote = onRun('claude-code');

  it('cleans the tool name and runtime before they reach a summary', () => {
    const port = vi.fn();
    writeToolUse(
      toolCall({ name: 'Ba\u202esh', runtime: 'claude\u200b-code' }),
      { toolCall: port },
      remote
    );
    expect(port.mock.calls[0]![0]).toMatchObject({ name: 'Bash', runtime: 'claude-code' });
  });

  it('is refused when its name reads as a sentence, or its runtime is not its run’s', () => {
    const port = vi.fn();
    const ports: RecordPorts = { toolCall: port };
    expect(writeToolUse(toolCall({ name: 'Bash at Full access' }), ports, remote)).toBe(false);
    expect(writeToolUse(toolCall({ runtime: 'codex' }), ports, remote)).toBe(false);
    expect(writeToolUse(toolCall({ name: 'mcp__github__create_issue' }), ports, remote)).toBe(true);
    expect(port).toHaveBeenCalledTimes(1);
  });

  it('carries its phase to the writer, which never takes its words from it', () => {
    const port = vi.fn();
    writeToolUse(toolCall({ phase: 'still_running' }), { toolCall: port }, remote);
    expect(port.mock.calls[0]![0]).toMatchObject({ phase: 'still_running' });
  });

  it('is refused when its input is past the cut, or cut without naming the whole by its digest', () => {
    const port = vi.fn();
    const ports: RecordPorts = { toolCall: port };
    expect(writeToolUse(toolCall({ input: 'x'.repeat(8_001) }), ports, remote)).toBe(false);
    expect(
      writeToolUse(toolCall({ input: 'x'.repeat(8_000), inputTruncated: true }), ports, remote)
    ).toBe(false);
    expect(
      writeToolUse(
        toolCall({ input: 'x'.repeat(8_000), inputTruncated: true, inputDigest: 'b'.repeat(64) }),
        ports,
        remote
      )
    ).toBe(true);
    expect(port).toHaveBeenCalledTimes(1);
  });

  it('keeps this Mac’s own rows in today’s shape: a W14 field from its sink is refused', () => {
    const port = vi.fn();
    expect(writeToolUse(toolCall({ phase: 'still_running' }), { toolCall: port }, LOCAL)).toBe(
      false
    );
    expect(writeToolUse(toolCall({}), { toolCall: port }, LOCAL)).toBe(true);
  });
});
