/**
 * A message that waited for a free agent program starts only if whoever sent it
 * may still send: an agent whose token was revoked in the wait, or a key that
 * was deleted, turned off or ran out in it, starts nothing, and the run says why.
 *
 * Over the real run record, dispatcher, launch path and stored credentials, with
 * the check startup wires. Only the runtime and its line of programs are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { chatMessages } from '@dorkos/db';
import { AgentIdentityService } from '../../services/core/agent-identity/agent-identity-service.js';
import { setProtectedAccountRoots } from '../../services/core/protected-paths/protected-path-roots.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { handOverTurn } from '../../services/runs/index.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import {
  AGENT,
  boot,
  h,
  kill,
  pass,
  settle,
  setUpHarness,
  tearDownHarness,
} from '../../services/runs/__tests__/restart-harness.js';
import { runCallerRevoked } from '../steps/permissions/run-sender.js';

const KEY = 'key-build-bot';

/** Who waits for a program, oldest first. */
let asks: TurnSlotAsk[];
/** False while every program is busy. */
let programFree: boolean;
let identity: AgentIdentityService;

/** A program comes free: whoever waits gets it. */
async function free(): Promise<void> {
  programFree = true;
  for (const ask of asks.splice(0)) if (ask.isWanted()) ask.onAnswer(() => undefined);
  await settle();
}

const start = () => boot({}, { callerRevoked: runCallerRevoked(h.db) });

/** A chat an agent starts, as `session_start` hands it over. */
const spinOff = (): StartTurnInput => ({
  sessionId: crypto.randomUUID(),
  agentId: AGENT.id,
  cwd: AGENT.home,
  content: 'sort the ledger',
  origin: { kind: 'agent-launch' },
  tier: 'owner',
  runtime: h.inner.type,
  launcher: { kind: 'agent', agentPath: AGENT.home },
});

/** A message posted to a chat, as the message route hands it over. */
const posted = (launcher: StartTurnInput['launcher']): StartTurnInput => ({
  sessionId: h.sessionId,
  content: 'sort the ledger',
  origin: { kind: 'agent-launch' },
  tier: 'owner',
  launcher,
  chatBox: { window: 'build-window', messageId: crypto.randomUUID() },
});

const SENDERS = [
  // Waits before its turn is built, so its run is cancelled.
  ['a chat an agent starts', spinOff, 'agent', 'caller_revoked'],
  // These wait inside their turn, which is refused.
  [
    'an agent’s posted message',
    () => posted({ kind: 'agent', agentPath: AGENT.home }),
    'agent',
    'caller-revoked',
  ],
  [
    'a key’s posted message',
    () => posted({ kind: 'program', keyId: KEY }),
    'key',
    'caller-revoked',
  ],
] as const;

/** Take the sender's access away, as removing the agent or deleting the key does. */
async function revoke(credential: 'agent' | 'key'): Promise<void> {
  if (credential === 'agent') await identity.revoke(AGENT.home);
  else h.db.$client.prepare('DELETE FROM apikey WHERE id = ?').run(KEY);
}

/** Hand it over and let it reach the line; its run, waiting. */
async function sendAndWait(input: StartTurnInput): Promise<TurnRun> {
  void handOverTurn(input);
  await settle();
  // A new chat's first message is handed over by the worker.
  await pass();
  expect(asks).toHaveLength(1);
  expect(h.answered).toEqual([]);
  return h.record!.store.listForChat(input.sessionId)[0]!;
}

/** Why a run started nothing: cancelled before its launch, or refused in its turn. */
const why = (run: TurnRun) => {
  const { ending, endingDetail } = h.record!.store.get(run.id)!;
  return endingDetail.cancelledBecause ?? endingDetail.refusal ?? ending;
};

beforeEach(async () => {
  await setUpHarness();
  // A new chat's folder is checked against the account folders, as startup names them.
  setProtectedAccountRoots(() => []);
  asks = [];
  programFree = false;
  (h.inner as AgentRuntime).claimTurnSlot = vi.fn((_chat: string, ask: TurnSlotAsk) => {
    if (programFree) return { ready: true as const, release: () => undefined };
    asks.push(ask);
    return { ready: false as const, cancel: () => void (asks = asks.filter((a) => a !== ask)) };
  });
  runtimeRegistry.register(h.inner);
  h.db.$client
    .prepare(
      `INSERT INTO apikey (id, name, start, prefix, reference_id, key, created_at, updated_at)
       VALUES (?, 'Build bot', 'dk_x', 'dk_', 'owner-1', 'hash', 1, 1)`
    )
    .run(KEY);
  identity = new AgentIdentityService(h.db);
  await identity.mint({ agentPath: AGENT.home, displayName: 'Porter' });
  start();
});

afterEach(async () => {
  await tearDownHarness();
});

describe('a message that waited for a free agent', () => {
  it.each(SENDERS)('%s runs once its sender still may', async (_name, input) => {
    await sendAndWait(input());
    await free();
    expect(h.answered).toHaveLength(1);
  });

  it.each(SENDERS)(
    '%s starts nothing once access is gone',
    async (_name, input, credential, reason) => {
      const run = await sendAndWait(input());
      await revoke(credential);
      await free();
      await pass();
      expect(h.answered).toEqual([]);
      expect(why(run)).toBe(reason);
    }
  );

  it('starts nothing after a restart in the wait, once access is gone', async () => {
    const run = await sendAndWait({ ...spinOff(), sourceRef: 'demo-start:k1' });
    kill();
    asks = [];
    await revoke('agent');
    start();
    await pass();
    await free();
    expect(h.answered).toEqual([]);
    expect(why(run)).toBe('caller_revoked');
  });

  it('runs once after a restart in the wait, when its sender still may', async () => {
    await sendAndWait({ ...spinOff(), sourceRef: 'demo-start:k1' });
    kill();
    asks = [];
    start();
    await pass();
    await free();
    expect(h.answered).toHaveLength(1);
  });

  it('keeps waiting while its sender cannot be checked, and runs once it can', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let broken = true;
      const check = runCallerRevoked(h.db);
      kill();
      boot(
        {},
        {
          callerRevoked: (run) => {
            if (broken && asks.length === 0 && programFree) throw new Error('database is busy');
            return check(run);
          },
        }
      );
      await sendAndWait(spinOff());
      await free();
      expect(h.answered).toEqual([]);
      broken = false;
      vi.setSystemTime(Date.now() + 60_000);
      await vi.waitFor(() => expect(h.answered).toHaveLength(1), { timeout: 8_000 });
    } finally {
      vi.useRealTimers();
    }
    // The one complaint this case makes on purpose.
    h.errors.mock.calls.length = 0;
  }, 15_000);
});

describe('who sent a run', () => {
  const ago = new Date(Date.now() - 60_000).toISOString();

  /** A chat message from the agent, and the run it waits in. */
  function chatRun(kind: 'message' | 'report'): TurnRun {
    const id = crypto.randomUUID();
    h.db
      .insert(chatMessages)
      .values({
        id,
        kind,
        fromSessionId: crypto.randomUUID(),
        fromAgentPath: AGENT.home,
        fromAgentName: 'Porter',
        toSessionId: h.sessionId,
        text: 'sorted',
        delivery: 'queue',
        ceilingJson: '{}',
        status: 'queued',
        createdAt: ago,
        updatedAt: ago,
      })
      .run();
    return h.record!.store.create({
      chatKey: h.sessionId,
      status: 'queued',
      openedBy: 'caller',
      origin: { kind: 'chat-message' },
      sourceRef: `chat-message:${id}`,
    });
  }

  it.each([
    ['an agent’s own message', 'message', true],
    ['a report DorkOS wrote for its chat', 'report', false],
  ] as const)('asks about %s', async (_name, kind, gone) => {
    const run = chatRun(kind);
    expect(runCallerRevoked(h.db)(run)).toBe(false);
    await revoke('agent');
    expect(runCallerRevoked(h.db)(run)).toBe(gone);
  });

  it('asks a continuation about the sender and the time of the run it carries on', async () => {
    const first = chatRun('message');
    await revoke('agent');
    // Added again since: what it sends now may start, what it sent before may not.
    await identity.mint({ agentPath: AGENT.home, displayName: 'Porter' });
    const carriedOn = { ...first, id: 'next', continuesRunId: first.id, sourceRef: 'restart:x' };
    expect(runCallerRevoked(h.db)(carriedOn)).toBe(true);
    const now = { ...first, id: 'other', sourceRef: null };
    expect(runCallerRevoked(h.db)(now)).toBe(false);
  });
});
