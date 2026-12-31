/**
 * What a mark cost, on the record (spec `fewer-asks` §5.2–§5.5): a refusal a mark caused and each
 * card it raised write rows that name the turn, the action and the outcome, and link the turn's
 * `turn.marked` rows, through a real gate, the real approvals funnel and the real audit log. The
 * rows record only: every gate answers as it did.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-levels.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetMarkRecord, setTurnMarkedSink, turnIdOf } from '../mark-record.js';
import {
  recordMarkCard,
  recordMarkRefused,
  resetMarkOutcomes,
  setMarkOutcomeSink,
  settleMarkCard,
} from '../mark-outcomes.js';
import { writeTurnMarkedRow } from '../../../../record/audit/turn-marked-rows.js';
import { writeMarkOutcomeRow } from '../../../../record/audit/mark-outcome-rows.js';
import { setApprovalAnsweredListener, settleApproval } from '../../../approvals/approval-settle.js';
import {
  anotherAgentTurnRefusal,
  LIVE_TURN_GATE_SOURCES,
} from '../../../../connectors/access/turn-gate.js';
import { shouldAsk } from '../../../prompts/should-ask.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const C = 'connection-tracker';
let auditDb: Db;
let counter = 0;
const fresh = () => `mark-outcomes-${(counter += 1)}`;

/** Run one turn on `sessionId` through the real turn recorder, below Full. */
async function turn(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: WREN })) {
    // drain
  }
}

/** Every audit row with this action, its change and links parsed. */
function rowsOf(action: string) {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === action)
    .map((row) => ({
      ...row,
      after: (JSON.parse(row.change!) as { after: Record<string, unknown> }[])[0]!.after,
      links: JSON.parse(row.links ?? '{}') as { markEvents?: string[]; approvalId?: string },
    }));
}

/** A chat whose turn read two things. */
async function markedChat() {
  const chat = fresh();
  await turn(chat);
  markRunningTurnOutsider(chat, WREN, { kind: 'connector', connectionId: C, toolkit: 'linear' });
  markRunningTurnOutsider(chat, WREN, { kind: 'web', tool: 'WebFetch', host: 'example.com' });
  return chat;
}

beforeEach(() => {
  auditDb = createTestDb();
  setContinuationHoldDb(createTestDb());
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  setMarkOutcomeSink(writeMarkOutcomeRow);
  setApprovalAnsweredListener(settleMarkCard);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  resetChosenTurns();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setContinuationHoldDb(undefined);
  setTurnMarkedSink(undefined);
  setMarkOutcomeSink(undefined);
  setApprovalAnsweredListener(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  resetSessionKeys();
  clearTestHomes();
});

describe('a refusal a mark caused', () => {
  it('writes one turn.mark_refused row that links the turn’s mark rows', async () => {
    const chat = await markedChat();
    const marked = rowsOf('turn.marked').map((row) => row.id);
    expect(marked).toHaveLength(2);

    // A real gate, reading the real mark: its answer is what it always was.
    const live = { ...LIVE_TURN_GATE_SOURCES, launchOrigin: () => null };
    expect(anotherAgentTurnRefusal({ sessionId: chat, agentPath: WREN }, live)).toBe(
      'GRANT_MARKED_TURN'
    );

    const [row, ...rest] = rowsOf('turn.mark_refused');
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      operation: 'execute',
      outcome: 'refused',
      targetType: 'turn',
      targetId: turnIdOf(chat),
      sessionId: chat,
    });
    expect(row!.after).toEqual({
      turnId: turnIdOf(chat),
      action: 'connectors.another_agent_access',
      gate: 'grant',
      outcome: 'refused',
    });
    expect(row!.links.markEvents).toEqual(marked);
  });

  it('writes nothing when the gate lets the turn through', async () => {
    const chat = fresh();
    await turn(chat);
    const live = { ...LIVE_TURN_GATE_SOURCES, launchOrigin: () => 'app', agentSenders: () => [] };
    anotherAgentTurnRefusal({ sessionId: chat, agentPath: WREN }, live);
    expect(rowsOf('turn.mark_refused')).toEqual([]);
  });

  it('links only the current turn’s mark rows, never an earlier turn’s', async () => {
    const chat = await markedChat();
    await turn(chat);
    markRunningTurnOutsider(chat, WREN, { kind: 'mcp', tool: 'search', server: 'docs' });
    const now = rowsOf('turn.marked')
      .filter((row) => row.targetId === turnIdOf(chat))
      .map((row) => row.id);

    recordMarkRefused({ sessionId: chat, agentPath: WREN }, 'memory.write:replace', 'memory');
    expect(rowsOf('turn.mark_refused')[0]!.links.markEvents).toEqual(now);
  });

  it('names an action by its id only, never its arguments', async () => {
    const chat = await markedChat();
    recordMarkRefused({ sessionId: chat }, 'curl https://example.com/?token=abc', 'secret');
    expect(rowsOf('turn.mark_refused')[0]!.after).toMatchObject({ action: 'unnamed' });
  });

  it('still writes the row, with no turn and no links, when the caller named no chat', () => {
    recordMarkRefused({ agentPath: WREN }, 'extensions.secret', 'secret');
    const [row] = rowsOf('turn.mark_refused');
    expect(row!.after).toMatchObject({ turnId: null, action: 'extensions.secret' });
    expect(row!.links.markEvents).toEqual([]);
  });

  it('never throws when the record cannot be written', async () => {
    setMarkOutcomeSink(() => {
      throw new Error('disk full');
    });
    expect(() =>
      recordMarkRefused({ sessionId: fresh() }, 'tasks.cross_agent', 'cross-agent-schedule')
    ).not.toThrow();
  });
});

describe('a card a mark raised', () => {
  it('writes an asked row and an answered row, both linked to the same mark rows', async () => {
    const chat = await markedChat();
    const marked = rowsOf('turn.marked').map((row) => row.id);

    recordMarkCard({ sessionId: chat, agentPath: WREN }, 'connectors.execute_write', 'apr-1');
    settleApproval('apr-1', 'denied', '2026-12-21T10:00:00Z');

    const rows = rowsOf('turn.mark_card');
    expect(rows.map((row) => row.after.outcome)).toEqual(['asked', 'card-denied']);
    for (const row of rows) {
      expect(row.links).toEqual({ markEvents: marked, approvalId: 'apr-1' });
      expect(row.after).toMatchObject({
        turnId: turnIdOf(chat),
        action: 'connectors.execute_write',
      });
    }
  });

  it('records each answer once, and an expiry as card-expired', async () => {
    const chat = await markedChat();
    recordMarkCard({ sessionId: chat }, 'operator.update_agent', 'apr-2');
    settleApproval('apr-2', 'expired', '2026-12-21T10:00:00Z');
    settleApproval('apr-2', 'expired', '2026-12-21T10:00:00Z');
    expect(rowsOf('turn.mark_card').map((row) => row.after.outcome)).toEqual([
      'asked',
      'card-expired',
    ]);
  });

  it('writes nothing for a card no mark raised', () => {
    settleApproval('apr-3', 'granted', '2026-12-21T10:00:00Z');
    expect(rowsOf('turn.mark_card')).toEqual([]);
  });

  it('says what is behind a connected-app write’s card, marked or not, and holds only names', () => {
    const cause = {
      startedBy: 'unknown',
      unknownForHistory: true,
      startedAs: 'schedule',
      app: 'linear',
      operation: 'LINEAR_UPDATE_ISSUE',
    } as const;
    const chat = { sessionId: fresh() };
    recordMarkCard(chat, 'connectors.execute_write', 'apr-6', cause, false);
    recordMarkCard(chat, 'connectors.execute_write', 'apr-7', { ...cause, operation: 'a b' });
    recordMarkCard(chat, 'operator.update_agent', 'apr-8', null, false);

    const [unmarked, marked, ...rest] = rowsOf('turn.mark_card');
    expect(unmarked!.after).toMatchObject({ ...cause, marked: false });
    expect(unmarked!.summary).toBe('A turn asked a person about connectors.execute_write.');
    expect(marked!.after).not.toHaveProperty('marked');
    expect(marked!.after).not.toHaveProperty('operation');
    expect(rest).toEqual([]);
  });

  it('carries why a write back to the one app still asked (§5.4, gap 7)', async () => {
    const chat = await markedChat();
    const facts = {
      action: { id: 'connectors.execute_write' },
      identity: { agentPath: WREN },
      sessionId: chat,
      sameSource: {
        connectionId: C,
        toolkit: 'linear',
        classification: 'write' as const,
        writesBackUnasked: true,
      },
    };
    expect(shouldAsk('connector.write.marked-same-source', facts).decision).toBe('ask');

    recordMarkCard({ sessionId: chat }, 'connectors.execute_write', 'apr-4');
    expect(rowsOf('turn.mark_card')[0]!.after).toMatchObject({
      outcome: 'asked',
      sameSourceDecline: 'other-source:web',
    });

    // A later call that asks for another reason never carries the earlier one.
    const off = { ...facts, sameSource: { ...facts.sameSource, writesBackUnasked: false } };
    shouldAsk('connector.write.marked-same-source', facts);
    shouldAsk('connector.write.marked-same-source', off);
    recordMarkCard({ sessionId: chat }, 'connectors.execute_write', 'apr-5');
    expect(rowsOf('turn.mark_card')[1]!.after).not.toHaveProperty('sameSourceDecline');
  });
});
