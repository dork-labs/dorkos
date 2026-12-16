/**
 * An account notice on this Mac reaches the person when the chat's agent is
 * unknown (step C13-5b, Security's ruling): a runtime acts for a chat only in
 * `account.limited` or `account.reset`; when the chat's own session record
 * cannot say whether it has an agent, only this Mac's own sink, by identity,
 * may report it; when the record names an agent, it may not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata, sessionNativeBindings, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord, ComputerRecordOf } from '@dorkos/shared/computer-records';
import { registerTestHomes } from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { setAgentHomeRegistry } from '../../../core/agent-identity/agent-home.js';
import { chatAgentOf } from '../../../../startup/records/record-ports.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { agentlessRefusal, type ChatAgentAnswer } from '../agentless.js';
import { mintLocalRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordFrom,
  type RecordWriters,
} from '../index.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const AT = 1_764_547_200_000;
const CREATED = '2026-12-12T00:00:00.000Z';
const HOME = '/agents/demo';
const runtime = { kind: 'runtime', runtime: 'codex' } as const;

let db: Db;
let store: RunStore;
let writers: RecordWriters;
let counter = 0;

/** A chat on this computer whose one run, on Codex, recorded no agent. */
function noRecordedAgent(): string {
  const chat = `chat-agentless-${(counter += 1)}`;
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'ended', agentId: null, runtime: 'codex', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  return chat;
}

const reset = (chatId: string): ComputerRecordOf<'notice'> => ({
  kind: 'notice',
  actor: runtime,
  at: AT,
  chatId,
  notice: {
    notificationKind: 'account.reset',
    accountId: 'default',
    resetsAt: null,
    resetConfirmedAt: '2026-12-11T12:00:00.000Z',
    pausedCount: 1,
  },
});
const shellDown = (chatId: string): ComputerRecord => ({
  kind: 'notice',
  actor: runtime,
  at: AT,
  chatId,
  notice: { notificationKind: 'shell.check_down', phase: 'down', since: AT, full: false },
});
const beat = (chatId: string): ComputerRecordOf<'beat_noted'> => ({
  kind: 'beat_noted',
  actor: runtime,
  at: AT,
  chatId,
});
const write = (record: ComputerRecord, from: RecordFrom = mintLocalRecordFrom()) =>
  writers.write(record, from);
const answering = (answer: ChatAgentAnswer) =>
  setRecordPorts({ chatAgent: answer === undefined ? undefined : () => answer });

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  setRecordPorts({ notice: () => undefined, beatNoted: () => undefined });
});

afterEach(() => {
  resetRecordPorts();
  setAgentHomeRegistry(undefined);
});

describe('this Mac’s own account notice, for a chat whose agent its record cannot say', () => {
  it('is written, so the person hears their account ran out', () => {
    answering('unknown');
    expect(write(reset(noRecordedAgent()))).toBe(true);
  });

  it('counts as this Mac’s only by identity: a structural copy of the source is refused', () => {
    answering('unknown');
    const chat = noRecordedAgent();
    const copies = [
      JSON.parse(JSON.stringify(mintLocalRecordFrom())) as RecordFrom,
      { ...mintLocalRecordFrom() } as RecordFrom,
    ];
    for (const copy of copies)
      expect(() => write(reset(chat), copy)).toThrow(/built by the server/);
  });

  it('is refused for any kind but the two account notices', () => {
    answering('unknown');
    expect(write(shellDown(noRecordedAgent()))).toBe(false);
    expect(write(beat(noRecordedAgent()))).toBe(false);
  });

  it('is refused when the record names an agent, as before', () => {
    answering('agent');
    expect(write(reset(noRecordedAgent()))).toBe(false);
  });

  it('still needs every run of the chat agentless and on the actor’s runtime', () => {
    answering('unknown');
    const withAgent = noRecordedAgent();
    db.update(turnRuns)
      .set({ agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB' })
      .where(eq(turnRuns.sessionId, withAgent))
      .run();
    expect(write(reset(withAgent))).toBe(false);
    const otherRuntime = reset(noRecordedAgent());
    expect(write({ ...otherRuntime, actor: { kind: 'runtime', runtime: 'claude-code' } })).toBe(
      false
    );
  });

  it('is refused when nothing can read the record', () => {
    answering(undefined);
    expect(write(reset(noRecordedAgent()))).toBe(false);
  });
});

describe('the rule itself, for every source', () => {
  it('refuses another computer’s account notice when the agent is unknown', () => {
    const chat = 'chat-agentless-remote';
    expect(agentlessRefusal(reset(chat), 'unknown', false)).toBeDefined();
    expect(agentlessRefusal(reset(chat), 'none', false)).toBeUndefined();
    expect(agentlessRefusal(reset(chat), 'agent', true)).toBeDefined();
    expect(agentlessRefusal(shellDown(chat), 'none', true)).toBeDefined();
  });
});

describe('a chat in an agent’s home whose runs recorded no agent (real database)', () => {
  it('is refused: the stored folder is the registered agent’s home', () => {
    registerTestHomes([HOME]);
    setRecordPorts({ chatAgent: (chatId) => chatAgentOf(db, chatId) });
    const chat = noRecordedAgent();
    db.insert(sessionMetadata)
      .values({ sessionId: chat, runtime: 'codex', createdAt: CREATED })
      .run();
    db.insert(sessionNativeBindings)
      .values({ sessionId: chat, runtime: 'codex', cwd: HOME, createdAt: CREATED })
      .run();
    expect(chatAgentOf(db, chat)).toBe('agent');
    expect(write(reset(chat))).toBe(false);
  });
});
