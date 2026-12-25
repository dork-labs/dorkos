/**
 * What a record may claim (spec `computer-side-starts-alone` §5.5; Security's
 * C13 read, M1 and M5): where a record came from is built by the server, a
 * record names only its own run or chat and that chat's agent, a record with
 * neither is the computer's, anything unknown refuses, and a mark only adds.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ComputerRecord, ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { RunStatus } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  carryTurnLevel,
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { mintLocalRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordFrom,
  type RecordWriters,
} from '../index.js';
import { RecordWriterNotReadyError } from '../ports.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const OTHER_EPOCH = '01OTHERBOOT000000000000000';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WD';
const AT = 1_764_547_200_000;

let db: Db;
let store: RunStore;
let writers: RecordWriters;
let counter = 0;
const fresh = () => `chat-writers-${(counter += 1)}`;

/** A run of `chat` on Codex for `agentId`, put straight into `status`, owned by `epoch`. */
function runOf(chat: string, status: RunStatus = 'running', agentId = AGENT, epoch = EPOCH) {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId, runtime: 'codex', ownerEpoch: epoch })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const agent = (agentId = AGENT) => ({ kind: 'agent', agentId }) as const;
const runtime = { kind: 'runtime', runtime: 'codex' } as const;
const beat = (
  chatId: string,
  actor: ComputerRecord['actor'] = agent()
): ComputerRecordOf<'beat_noted'> => ({
  kind: 'beat_noted',
  actor,
  at: AT,
  chatId,
});
const write = (record: ComputerRecord) => writers.write(record, mintLocalRecordFrom());

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  // Today's functions, as the boot registers them; a beat note and a config write just count.
  setRecordPorts({
    agentOf: (id) => (id === AGENT ? { name: 'Demo', path: '/agents/demo' } : undefined),
    beatNoted: () => undefined,
    configWrite: () => undefined,
    notice: () => undefined,
    carryLevel: carryTurnLevel,
  });
});

afterEach(() => {
  resetRecordPorts();
  vi.restoreAllMocks();
});

describe('where a record came from is built by the server (M1)', () => {
  it('throws for a source that only looks like this computer', () => {
    const chat = fresh();
    runOf(chat);
    const lookAlike = JSON.parse(JSON.stringify(mintLocalRecordFrom())) as RecordFrom;
    expect(() => writers.write(beat(chat), lookAlike)).toThrow(/built by the server/);
  });

  it('does not type-check without one', () => {
    const chat = fresh();
    runOf(chat);
    // @ts-expect-error -- `from` is required, with no default.
    expect(() => writers.write(beat(chat))).toThrow(/built by the server/);
  });
});

describe('a writer whose port is not registered fails loudly', () => {
  it('throws, naming the kind and the port, for the producer’s wrapper to log', () => {
    const chat = fresh();
    runOf(chat);
    resetRecordPorts();
    setRecordPorts({ agentOf: () => ({ name: 'Demo', path: '/agents/demo' }) });
    expect(() => write(beat(chat))).toThrow(
      new RecordWriterNotReadyError('beat_noted', 'beatNoted')
    );
  });
});

describe('a record that names a run (M1, K3)', () => {
  it('is written when the run is this computer’s, live, and the actor is its agent', () => {
    const chat = fresh();
    const run = runOf(chat);
    expect(write({ ...beat(chat), runId: run.id })).toBe(true);
  });

  it.each<[string, () => ComputerRecord]>([
    ['an unknown run', () => ({ ...beat(fresh()), runId: '01HZY8X3K7Q4M2N6P9R5T1V0WZ' })],
    [
      'a live run another process holds',
      () => {
        const chat = fresh();
        return { ...beat(chat), runId: runOf(chat, 'running', AGENT, OTHER_EPOCH).id };
      },
    ],
    [
      'a run that has ended',
      () => {
        const chat = fresh();
        return { ...beat(chat), runId: runOf(chat, 'ended').id };
      },
    ],
    [
      'an actor that is not the run’s',
      () => {
        const chat = fresh();
        return { ...beat(chat, agent(OTHER_AGENT)), runId: runOf(chat).id };
      },
    ],
    [
      'a runtime as actor on a run that has an agent',
      () => {
        const chat = fresh();
        return { ...beat(chat, runtime), runId: runOf(chat).id };
      },
    ],
    ['a run of another chat', () => ({ ...beat(fresh()), runId: runOf(fresh()).id })],
  ])('refuses %s', (_case, record) => {
    expect(write(record())).toBe(false);
  });
});

describe('a record that names a chat and no run (M1)', () => {
  it('is written when the chat is on this computer and the actor is its agent', () => {
    const chat = fresh();
    runOf(chat, 'ended');
    expect(write(beat(chat))).toBe(true);
  });

  it('counts a chat an earlier boot of this computer ran as placed here', () => {
    const chat = fresh();
    runOf(chat, 'ended', AGENT, OTHER_EPOCH);
    expect(write(beat(chat))).toBe(true);
  });

  it.each<[string, () => ComputerRecord]>([
    ['a chat nobody placed', () => beat(fresh())],
    [
      'another agent as actor',
      () => {
        const chat = fresh();
        runOf(chat);
        return beat(chat, agent(OTHER_AGENT));
      },
    ],
    [
      'a runtime as actor, with no agent known for the chat',
      () => {
        const chat = fresh();
        runOf(chat);
        return beat(chat, runtime);
      },
    ],
  ])('refuses %s', (_case, record) => {
    expect(write(record())).toBe(false);
  });

  it('refuses when the lookup fails, and falls back to nothing', () => {
    const chat = fresh();
    runOf(chat);
    vi.spyOn(store, 'listForChat').mockImplementation(() => {
      throw new Error('disk gone');
    });
    expect(write(beat(chat))).toBe(false);
  });
});

describe('a record with no run and no chat is the computer’s (M1)', () => {
  const config = (actor: ComputerRecord['actor']): ComputerRecord => ({
    kind: 'config_write',
    actor,
    at: AT,
    subsystem: 'the Doe sign-in',
    section: 'runtimes',
    before: {},
    after: {},
  });

  it('is written with a runtime as actor', () => {
    expect(write(config(runtime))).toBe(true);
  });

  it('refuses an agent as actor', () => {
    expect(write(config(agent()))).toBe(false);
  });
});

describe('a payload that names an agent names the actor', () => {
  const rulesNotice = (chat: string, agentId: string): ComputerRecord => ({
    kind: 'notice',
    actor: agent(),
    at: AT,
    chatId: chat,
    notice: { notificationKind: 'agent.folder_rules_too_long', agentId, hash: 'ab12' },
  });

  it('writes a notice about the actor', () => {
    const chat = fresh();
    runOf(chat);
    expect(write(rulesNotice(chat, AGENT))).toBe(true);
  });

  it('refuses a notice about another agent', () => {
    const chat = fresh();
    runOf(chat);
    expect(write(rulesNotice(chat, OTHER_AGENT))).toBe(false);
  });
});

describe('a required re-key that is refused throws, so the re-key rolls back', () => {
  it('throws for a record that does not parse', () => {
    const record = {
      kind: 'chat_rekeyed',
      actor: agent(),
      at: AT,
      fromChatId: fresh(),
      required: true,
    } as unknown as ComputerRecord;
    expect(() => write(record)).toThrow(/does not parse/);
  });

  it('refuses a re-key that names an agent: it is the runtime’s own rename', () => {
    const record: ComputerRecord = {
      kind: 'chat_rekeyed',
      actor: agent(),
      at: AT,
      fromChatId: fresh(),
      toChatId: fresh(),
      required: false,
    };
    expect(write(record)).toBe(false);
  });

  it('throws when no port moves its rows; both ids are the port’s to decide (M3)', () => {
    const record: ComputerRecord = {
      kind: 'chat_rekeyed',
      actor: runtime,
      at: AT,
      fromChatId: fresh(),
      toChatId: fresh(),
      required: true,
    };
    expect(() => write(record)).toThrow(RecordWriterNotReadyError);
  });
});

describe('the local source has one minter (S-B)', () => {
  const src = path.resolve(fileURLToPath(import.meta.url), '../../../../..');
  const fromModule = path.join(src, 'services/runs/records/from');
  /** Every module specifier a file imports or re-exports, static or dynamic. */
  const specifiers = (text: string) =>
    [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/gu)].map((match) => match[1]!);

  it('only the writers, the in-process sink and the wire receiver import it', () => {
    const importers = fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && !/(^|\/)__tests__\//u.test(file))
      .filter((file) =>
        specifiers(fs.readFileSync(path.join(src, file), 'utf8')).some(
          (spec) =>
            spec.startsWith('.') &&
            path.resolve(path.dirname(path.join(src, file)), spec).replace(/\.[jt]s$/u, '') ===
              fromModule
        )
      )
      .sort();
    expect(importers).toEqual([
      'services/runs/records/index.ts',
      'services/runs/records/local-records.ts',
      'services/runs/wire-receipts/wire-receiver.ts',
    ]);
  });

  it('the wire receiver mints only another computer’s source, never the local one (W14)', () => {
    const receiver = fs.readFileSync(
      path.join(src, 'services/runs/wire-receipts/wire-receiver.ts'),
      'utf8'
    );
    const [statement] = receiver.match(/^import[^;]*from '\.\.\/records\/from\.js';/mu) ?? [];
    expect(statement).toMatch(/mintComputerRecordFrom/u);
    expect(statement).not.toMatch(/mintLocalRecordFrom|\*/u);
  });

  it('the record writers neither take the minter nor pass it on', () => {
    const index = fs.readFileSync(path.join(src, 'services/runs/records/index.ts'), 'utf8');
    const fromStatements = [...index.matchAll(/^(?:import|export)[^;]*from '\.\/from\.js';/gmu)];
    expect(fromStatements.length).toBeGreaterThan(0);
    for (const [statement] of fromStatements) {
      expect(statement).not.toMatch(/mintLocalRecordFrom|\*/u);
    }
  });
});

describe('a mark record only adds (M5)', () => {
  /** One turn through the real turn recorder, so the chat has a level. */
  async function turn(sessionId: string) {
    const recorder = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => 'bypassPermissions'
    );
    for await (const _event of recorder.sendMessage(sessionId, 'hi')) {
      // drain
    }
  }

  it('a clean chat carried onto a marked chat keeps every mark', async () => {
    const clean = fresh();
    const marked = fresh();
    runOf(clean);
    await turn(clean);
    await turn(marked);
    markRunningTurnOutsider(marked);
    expect(marksOf(marked, undefined).outsider).toBe(true);
    const carry: ComputerRecord = {
      kind: 'mark_raised',
      actor: agent(),
      at: AT,
      raised: { mark: 'alias_level', fromChatId: clean, toChatId: marked },
    };
    expect(write(carry)).toBe(true);
    expect(marksOf(marked, undefined).outsider).toBe(true);
  });
});

describe('a re-key names no agent, whatever else it carries (Security S-1, C13-3)', () => {
  it('refuses a re-key carrying a live run’s own agent and run id', () => {
    const chat = fresh();
    const run = runOf(chat);
    const rekey: ComputerRecord = {
      kind: 'chat_rekeyed',
      actor: agent(),
      at: AT,
      runId: run.id,
      fromChatId: chat,
      toChatId: fresh(),
      required: false,
    };
    expect(write(rekey)).toBe(false);
  });
});

describe('a notice about an agentless chat, from its runtime (C11 K5, C13-3)', () => {
  // The chat's own session record positively names no agent (Security S-A).
  beforeEach(() => setRecordPorts({ chatAgent: () => 'none' }));

  const reset = (
    chatId: string,
    actor: ComputerRecord['actor'] = runtime
  ): ComputerRecordOf<'notice'> => ({
    kind: 'notice',
    actor,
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
  /** A chat whose every run names no agent, on Codex. */
  const agentless = () => {
    const chat = fresh();
    db.update(turnRuns)
      .set({ agentId: null })
      .where(eq(turnRuns.id, runOf(chat, 'ended').id))
      .run();
    return chat;
  };

  it('is written when no run of the chat has an agent and the runtime is the chat’s', () => {
    expect(write(reset(agentless()))).toBe(true);
  });

  it('refuses another runtime, a chat with an agent, and a chat placed elsewhere', () => {
    expect(write(reset(agentless(), { kind: 'runtime', runtime: 'claude-code' }))).toBe(false);
    const withAgent = fresh();
    runOf(withAgent, 'ended');
    expect(write(reset(withAgent))).toBe(false);
    expect(write(reset(fresh()))).toBe(false);
  });

  it('refuses when the chat, its placement or its run cannot be read', () => {
    const chat = agentless();
    const runs = vi.spyOn(store, 'listForChat').mockImplementation(() => {
      throw new Error('the run record is unreadable');
    });
    expect(write(reset(chat))).toBe(false);
    runs.mockRestore();
    const live = runOf(fresh());
    vi.spyOn(store, 'get').mockImplementation(() => {
      throw new Error('the run is unreadable');
    });
    expect(write({ ...beat(live.sessionId), runId: live.id })).toBe(false);
  });

  // A run that recorded no agent is not that fact: only the chat's own record is (S-A). An
  // undetermined record on this Mac is C13-5b's case (`agentless-notices.test.ts`).
  it.each(['agent', undefined] as const)('refuses when its record says %s', (answer) => {
    setRecordPorts({ chatAgent: answer && (() => answer) });
    expect(write(reset(agentless()))).toBe(false);
  });

  it('refuses a runtime acting for the chat in any record but an account notice (S-B)', () => {
    expect(write(beat(agentless(), runtime))).toBe(false);
    const down: ComputerRecord = {
      kind: 'notice',
      actor: runtime,
      at: AT,
      chatId: agentless(),
      notice: { notificationKind: 'shell.check_down', phase: 'down', since: AT, full: false },
    };
    expect(write(down)).toBe(false);
  });
});

describe('a folder-rules notice whose agent the directory does not know (Security S-4 on C13-3)', () => {
  it('is refused, and raises nothing', () => {
    const chat = fresh();
    runOf(chat);
    const notice = vi.fn();
    setRecordPorts({ agentOf: () => undefined, notice });
    const rules: ComputerRecord = {
      kind: 'notice',
      actor: agent(),
      at: AT,
      chatId: chat,
      notice: { notificationKind: 'agent.folder_rules_too_long', agentId: AGENT, hash: 'ab12' },
    };
    expect(write(rules)).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });
});

describe('the folder-rules notice on a launch’s starting run (C13-3)', () => {
  const rules = (runId: string, chatId: string, agentId = AGENT): ComputerRecord => ({
    kind: 'notice',
    actor: agent(agentId),
    at: AT,
    runId,
    chatId,
    notice: { notificationKind: 'agent.folder_rules_too_long', agentId, hash: 'ab12' },
  });

  it('is written on this computer’s starting run when the row’s agent is the actor', () => {
    const chat = fresh();
    expect(write(rules(runOf(chat, 'starting').id, chat))).toBe(true);
  });

  it('refuses another computer’s starting run, another agent, a finished run, and other kinds', () => {
    const on = (status: RunStatus, agentId = AGENT, epoch = EPOCH) => {
      const chat = fresh();
      return rules(runOf(chat, status, agentId, epoch).id, chat);
    };
    expect(write(on('starting', AGENT, OTHER_EPOCH))).toBe(false);
    expect(write(on('starting', OTHER_AGENT))).toBe(false);
    expect(write(on('ended'))).toBe(false);
    const chat = fresh();
    expect(write({ ...beat(chat), runId: runOf(chat, 'starting').id })).toBe(false);
  });
});
