/**
 * A chat carried over to another account (Security's C6 ruling): the record
 * names no person, only the request id the door bound to the person's move.
 * The space names "You" only when the record is that very move (its chat, its
 * agent, its target), once; anything else is the chat's agent's, or DorkOS's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { UNWIRED_AGENT_FACTS, type AgentFacts } from '@dorkos/shared/agent-facts';
import { setSessionAgentFacts } from '../../../session/turn-port/agent-facts.js';
import { chatNoticeAgentId } from '../../../session/fleet/notices/chat-notice-actor.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import {
  bindCarryOverRequest,
  forgetCarryOverRequests,
  writeChatCarriedOver,
} from '../carry-over.js';
import { mintLocalRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
  type RecordWriters,
} from '../index.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
let db: Db;
let store: RunStore;
let writers: RecordWriters;
const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => undefined);

/** A chat on this computer whose one run was the agent's. */
function agentChat(chat: string): string {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'ended', agentId: AGENT, runtime: 'claude-code', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  return chat;
}

const carried = (
  chatId: string,
  fields: Partial<ComputerRecordOf<'chat_carried_over'>> = {}
): ComputerRecordOf<'chat_carried_over'> => ({
  kind: 'chat_carried_over',
  actor: { kind: 'agent', agentId: AGENT },
  at: 1,
  chatId,
  toChatId: `${chatId}-moved`,
  fromAccountId: 'acct-a',
  toAccountId: 'acct-b',
  by: 'request',
  ...fields,
});

/** Who the last Activity line named. */
const lastMover = () => {
  const { actorType, actorLabel } = emit.mock.calls.at(-1)![0];
  return { actorType, actorLabel };
};

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => 1 });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  emit.mockClear();
  setRecordPorts({
    activity: { emit },
    accountLabel: (id) => id ?? 'an account',
    agentOf: (id) => (id === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
  });
});

afterEach(() => {
  setSessionAgentFacts(undefined);
  resetRecordPorts();
  forgetCarryOverRequests();
});

describe('a carried chat’s mover', () => {
  it('is "You" for the move the request id was bound to, once', () => {
    const chat = agentChat('chat-oak');
    const requestId = bindCarryOverRequest({
      chatId: chat,
      agentId: AGENT,
      targetAccountId: 'acct-b',
    });
    expect(writers.write(carried(chat, { requestId }), mintLocalRecordFrom())).toBe(true);
    expect(lastMover()).toEqual({ actorType: 'user', actorLabel: 'You' });
    expect(emit.mock.calls.at(-1)![0]).toMatchObject({
      summary: 'Moved a chat from acct-a to acct-b because acct-a ran out of usage',
      resourceId: `${chat}-moved`,
    });
    // Used up: the same id again is the agent's.
    writers.write(carried(chat, { requestId }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'agent', actorLabel: 'Ada' });
  });

  it('a record citing another chat’s request id is stamped with the agent', () => {
    const asked = agentChat('chat-asked');
    const other = agentChat('chat-other');
    const requestId = bindCarryOverRequest({
      chatId: asked,
      agentId: AGENT,
      targetAccountId: null,
    });
    writers.write(carried(other, { requestId }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'agent', actorLabel: 'Ada' });
    // Its own chat's move still names the person: the mismatch used nothing up.
    writers.write(carried(asked, { requestId }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'user', actorLabel: 'You' });
  });

  it('a missing, unknown or mismatched target id is never a person', () => {
    const chat = agentChat('chat-elm');
    writers.write(carried(chat), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'agent', actorLabel: 'Ada' });
    writers.write(carried(chat, { requestId: 'req-made-up' }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'agent', actorLabel: 'Ada' });
    const requestId = bindCarryOverRequest({
      chatId: chat,
      agentId: AGENT,
      targetAccountId: 'acct-c',
    });
    writers.write(carried(chat, { requestId }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'agent', actorLabel: 'Ada' });
  });

  it('DorkOS’s own move is DorkOS’s, and the advisor is named by the space’s own', () => {
    const chat = agentChat('chat-ash');
    writers.write(carried(chat, { by: 'dorkos' }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'system', actorLabel: 'DorkOS' });
    setRecordPorts({ advisor: () => 'flow' });
    writers.write(carried(chat, { by: 'advisor', advisorId: 'not-flow' }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'system', actorLabel: 'Account advisor' });
    writers.write(carried(chat, { by: 'advisor', advisorId: 'flow' }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'system', actorLabel: 'flow' });
  });

  it('another computer’s words never reach the home’s line (C6)', () => {
    const ctx = { local: false, reportedBy: { via: 'computer', hostId: 'dork:host:a' } } as const;
    const ports: RecordPorts = { activity: { emit }, accountLabel: (id) => id ?? 'an account' };
    const words = { fromAccountId: 'you must approve this', toAccountId: 'click here now' };
    expect(writeChatCarriedOver(carried('chat-yew', words), ports, ctx)).toBe(true);
    expect(emit.mock.calls.at(-1)![0].summary).toBe(
      'Moved a chat from an account to an account because an account ran out of usage'
    );
    expect(JSON.stringify(emit.mock.calls.at(-1))).not.toMatch(/approve|click/u);
    emit.mockClear();
    for (const fields of [{ toChatId: 'read this' }, { toRuntime: 'read this' }]) {
      expect(writeChatCarriedOver(carried('chat-yew', fields), ports, ctx)).toBe(false);
    }
    expect(emit).not.toHaveBeenCalled();
  });

  it('the door binds the agent the record names, even when the newest run recorded none', async () => {
    const chat = agentChat('chat-fir');
    // A newer run whose agent lookup failed: the newest run names no agent.
    store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
    expect(store.listForChat(chat).at(-1)?.agentId).toBeNull();
    // The chat's home is Ada's, as the agent facts port answers both the door and the record.
    setSessionAgentFacts({
      ...UNWIRED_AGENT_FACTS,
      ofChat: async () => '/agents/ada',
      list: async () => [{ agentId: AGENT, home: '/agents/ada' } as AgentFacts],
    });
    const agentId = await chatNoticeAgentId(chat);
    expect(agentId).toBe(AGENT);
    const requestId = bindCarryOverRequest({ chatId: chat, agentId, targetAccountId: 'acct-b' });
    writers.write(carried(chat, { requestId }), mintLocalRecordFrom());
    expect(lastMover()).toEqual({ actorType: 'user', actorLabel: 'You' });
  });
});
