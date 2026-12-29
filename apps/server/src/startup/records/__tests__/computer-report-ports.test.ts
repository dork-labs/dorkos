/**
 * The ports for what another computer reports (step W14): a relay event is the
 * home's system account's row, never a person's, naming the computer (Security
 * M2); a tool call's other phases are written under the one action, their
 * words from the home's own table.
 */
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { relayOwnerActor } from '../../../services/core/session-relay/live-deps.js';
import { resetRecordedToolCalls } from '../../../services/runtimes/shared/tools/record-tool-use.js';
import { heldTurnLine } from '@dorkos/shared/computer-records';
import {
  writeComputerHeldTurn,
  writeComputerRelay,
  writeRuntimeToolCall,
} from '../record-ports.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
let events: AuditEvent[];

beforeEach(() => {
  const db = createTestDb();
  const log = new AuditLog(db);
  events = [];
  log.observe((event) => events.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => null }),
  });
});

afterEach(() => {
  resetAuditTrail();
  resetRecordedToolCalls();
});

describe('another computer’s relay event', () => {
  it('is the home’s system account’s row, naming the computer, for the owner only (M2)', () => {
    expect(
      writeComputerRelay(
        {
          action: 'computer_relay.device.new',
          operation: 'access',
          outcome: 'ok',
          summary: 'A new device used chat from the web on a linked computer',
          target: { type: 'device', id: 'device-7' },
        },
        HOST,
        { actor: 'system', readers: 'owner' }
      )
    ).toBe(true);
    const [row] = events;
    expect(row).toMatchObject({
      action: 'computer_relay.device.new',
      source: { surface: 'relay', via: 'computer', hostId: HOST },
      visibility: 'participants',
    });
    expect(row!.actor.kind).not.toBe('person');
    expect(row!.participants).toEqual([relayOwnerActor().accountId]);
    expect(row!.participants![0]).not.toBe(row!.actor.accountId);
  });
});

describe('another computer’s tool call in another phase', () => {
  const call = {
    runtime: 'claude-code',
    sessionId: 'chat-1',
    toolCallId: 'toolu_1',
    name: 'Bash',
    input: '',
    reportedBy: { via: 'computer' as const, hostId: HOST },
  };

  it('is written under the one action, its summary from the home’s own table', () => {
    writeRuntimeToolCall({ ...call, phase: 'still_running' }, 'ok');
    writeRuntimeToolCall({ ...call, toolCallId: 'task_1', phase: 'helper_started' }, 'ok');
    expect(events.map((event) => [event.action, event.summary])).toEqual([
      ['runtime.tool_used', 'Began Bash; no result before the reply ended'],
      ['runtime.tool_used', 'Started a helper'],
    ]);
    expect(events[0]!.source).toMatchObject({ via: 'computer', hostId: HOST });
  });

  it('still records the call once it finishes', () => {
    writeRuntimeToolCall({ ...call, phase: 'still_running' }, 'ok');
    writeRuntimeToolCall(call, 'ok');
    expect(events.map((event) => event.summary)).toEqual([
      'Began Bash; no result before the reply ended',
      'Used Bash',
    ]);
  });

  it('never says a finished call is still running, whatever order they arrive in', () => {
    writeRuntimeToolCall(call, 'ok');
    writeRuntimeToolCall({ ...call, phase: 'still_running' }, 'ok');
    expect(events.map((event) => event.summary)).toEqual(['Used Bash']);
  });

  it('says a call came after its turn ended, with the time the computer gives, in any phase', () => {
    const cameLate = { computerTime: Date.UTC(2026, 0, 2, 3, 4, 5) };
    writeRuntimeToolCall({ ...call, cameLate, phase: 'still_running' }, 'ok');
    writeRuntimeToolCall({ ...call, cameLate }, 'ok');
    const unread = { computerTime: Number.MAX_SAFE_INTEGER };
    writeRuntimeToolCall({ ...call, toolCallId: 'toolu_2', cameLate: unread }, 'ok');
    writeRuntimeToolCall({ ...call, toolCallId: 'toolu_3' }, 'ok');
    const said =
      'Came after its turn ended; the computer says it was made at 2026-01-02T03:04:05.000Z';
    expect(events.map((event) => event.reason ?? null)).toEqual([
      said,
      said,
      'Came after its turn ended; the computer gave no time that can be read',
      null,
    ]);
  });

  it('names the helper a started helper’s row is, and reads a read-only call as access', () => {
    writeRuntimeToolCall({ ...call, toolCallId: 'task_1', phase: 'helper_started' }, 'ok');
    writeRuntimeToolCall({ ...call, name: 'Read', phase: 'still_running' }, 'ok');
    expect(events[0]!.target).toEqual({ type: 'helper', id: 'task_1' });
    expect(events[1]!.operation).toBe('access');
  });
});

describe('another computer’s held turn', () => {
  it('is a row by the turn’s agent, naming the computer, a refusal only when it was stopped', () => {
    const turn = { runtime: 'codex', sessionId: 'chat-1', agentPath: '/agents/tide' };
    const launched = heldTurnLine({ kind: 'launched', heldBy: 'mark', folders: 2 });
    const stopped = heldTurnLine({ kind: 'stopped', heldBy: 'mark' });
    expect(writeComputerHeldTurn(launched, turn, HOST)).toBe(true);
    expect(writeComputerHeldTurn(stopped, turn, HOST)).toBe(true);
    expect(events).toEqual([
      expect.objectContaining({ action: 'runtime.held_folders', outcome: 'ok' }),
      expect.objectContaining({
        action: 'runtime.held_turn_stopped',
        outcome: 'refused',
        error: stopped.reason,
      }),
    ]);
    for (const event of events) {
      expect(event.actor.kind).toBe('agent');
      expect(event.source).toMatchObject({ via: 'computer', hostId: HOST, sessionId: 'chat-1' });
    }
  });
});
