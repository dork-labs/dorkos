/**
 * `runs.get` and `runs.halt` (spec `send-to-an-agent` §9.1, §9.5, §9.6), through
 * the registry over the real run record and send store: who may read a run
 * (P10), stopping one that has not started, one that has and one that ended
 * (P38, P44, P45), and an agent reading a reply as another agent's words, its turn
 * marked by its chat's history and not by the run's own start (P43, P50).
 * Real SQLite; the chat's history is the runtime's transcript, the one edge
 * stood in for.
 *
 * @vitest-environment node
 */
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { HistoryMessage, StreamEvent } from '@dorkos/shared/types';
import type { RunFact } from '@dorkos/shared/turn-port';
import { ApprovalService } from '../../../core/approvals/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityInvocationContext,
  type CapabilityRegistry,
} from '../../../core/capabilities/index.js';
import { initPermissionGate } from '../../../core/capabilities/permission-enforcement.js';
import {
  callerChatOf,
  type ChatTurnPorts,
} from '../../../core/capabilities/context/caller-chat.js';
import { buildCaller } from '../../../core/capabilities/context/caller.js';
import { markCallerTurnWithSources } from '../../../core/capabilities/mark-caller-turn.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
} from '../../../core/turn-power/chat-outside-words.js';
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { renderChatMessage } from '../../../conversations/chat-messages/chat-message-fence.js';
import { holdRun, releaseRun } from '../../../session/turn-port/facts.js';
import { AGENT_IDENTITY_HEADER } from '../../../../lib/http/agent-identity-header.js';
import {
  installProgramReach,
  mcpSeatScopeOf,
} from '../../../../lib/program-reach/program-reach.js';
import {
  installPrograms,
  keyUser,
} from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../../index.js';
import { createRunFactsSink } from '../../run-facts-sink.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { AgentSendStore } from '../send-store.js';
import { SendLimits } from '../send-limits.js';
import type { DirectSendDeps } from '../send-deps.js';
import { runDoorCapabilities } from '../run-doors.js';

const AGENT_ID = '01JZ000000000000000000WREN';
const AGENT_PATH = '/agents/wren';
const READER_ID = '01JZ0000000000000000000ANA';
const READER_PATH = '/agents/ana';
const NO_RUN = { code: 'RUN_NOT_FOUND', error: 'No run you can read has that id.' };
const HASH = 'a'.repeat(64);

let record: RunRecord;
/** Whether the reading chat's turn is still live. */
let midTurn: boolean;
const chatTurn: ChatTurnPorts = {
  agentIdForPath: (home) => (home === READER_PATH ? READER_ID : undefined),
  resolveChat: (id) => id,
  liveRun: () => (midTurn ? { agentId: READER_ID } : undefined),
  projectorBusy: () => false,
  chatAgentPath: async () => READER_PATH,
};
let store: AgentSendStore;
let registry: CapabilityRegistry;
let report: (fact: RunFact) => void;
let holds: Db;
let db: Db;
/** The computer face's stop for one run: it confirms. */
const computerStop = vi.fn(async () => ({ outcome: 'acked' as const, runtime: 'claude-code' }));
const removeQueued = vi.fn(() => true);
/** The home's stop for a run another computer owns: that computer confirms. */
const stopElsewhere = vi.fn(async () => ({ outcome: 'acked' as const, runtime: 'claude-code' }));
const ELSEWHERE = remoteRunOwner(
  'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01',
  '01KJXYKJYW4N8QGQ5W4GB6YB01'
);
const histories = new Map<string, HistoryMessage[]>();
const held: string[] = [];
let counter = 0;
const fresh = (name: string) => `run-doors-${name}-${(counter += 1)}`;

/** A caller as the HTTP dispatcher mints one, from the request's facts. */
function as(who: 'person' | `key:${string}` | 'agent', chatId?: string) {
  const agentIdentity = {
    agentPath: READER_PATH,
    displayName: 'Ana',
    createdAt: '2026-12-01T12:00:00.000Z',
    // The chat its token names, as the identity step resolves it. HTTP names no `sessionId`.
    ...(chatId ? { chatId } : {}),
  };
  const facts =
    who === 'person'
      ? { headers: {} }
      : who === 'agent'
        ? { headers: { [AGENT_IDENTITY_HEADER]: 'token' }, agentIdentity }
        : { headers: {}, user: keyUser(who.slice(4)) };
  const callerPass = buildCaller(facts as never, {
    isPerson: () => who === 'person',
    ownerAccountId: () => 'owner-1',
    agentIdAt: () => READER_ID,
  });
  if (who === 'agent') return { callerPass, identity: agentIdentity };
  if (who === 'person') return { callerPass };
  // A key meets the registry's seat check too, as the HTTP dispatcher hands it over.
  const seatScope = mcpSeatScopeOf({ keyId: who.slice(4) });
  return { callerPass, ...(seatScope ? { seatScope } : {}) };
}

/** A key's level as Settings stores it. */
const levelJson = (name: keyof typeof PROGRAM_LEVELS) => JSON.stringify(PROGRAM_LEVELS[name]);

/** What a call answered, or what it refused with. */
async function call(
  id: 'runs.get' | 'runs.halt',
  runId: string,
  context: CapabilityInvocationContext
) {
  try {
    return { answer: (await registry.invoke(id, { runId }, context)) as Record<string, unknown> };
  } catch (err) {
    return { refused: (err as { payload?: unknown }).payload ?? err };
  }
}

/** A queued run in `chat`, sent by `callerKey`, with its send row. */
function queued(chat: string, callerKey = 'program:key-a'): string {
  const { runId } = record.port.start({
    sessionId: chat,
    agentId: AGENT_ID,
    cwd: AGENT_PATH,
    content: 'Summarise the week, please.',
    origin: { kind: 'direct-send', caller: 'program', wordsTrusted: false, marked: false },
    tier: 'owner',
  });
  sentBy(runId, chat, callerKey);
  return runId;
}

/** The send row that says `callerKey` started `runId`. */
function sentBy(runId: string, chat: string, callerKey: string): void {
  const kind = callerKey.split(':')[0] as 'program' | 'agent';
  const { seat } = store.claimSeat({
    agentId: AGENT_ID,
    caller: { kind, key: callerKey },
    conversationKey: chat,
    mintChat: () => chat,
    usable: () => true,
  });
  store.record({ runId, seat, requestHash: HASH, content: 'Summarise the week, please.' });
}

/** A run whose turn ran in `chat` and ended, its agent having written `said`. */
function ended(chat: string, said: string[], callerKey?: string): string {
  const runId = ulid();
  holdRun(runId);
  held.push(runId);
  const base = { runId, sessionId: chat, runtime: 'claude-code', runtimeTurnRef: 1 };
  report({ kind: 'started', ...base, openedBy: 'runtime' });
  report({ kind: 'ended', runId, ending: 'completed' });
  const run = record.store.get(runId)!;
  histories.set(chat, [
    { id: 'u1', role: 'user', content: 'Summarise the week, please.' },
    ...said.map((content, i) => ({
      id: `a${i}`,
      role: 'assistant' as const,
      content,
      timestamp: run.startedAt!,
    })),
  ]);
  if (callerKey) sentBy(runId, chat, callerKey);
  return runId;
}

/** Run one turn in a chat at Full autonomy, so its level and marks are recorded. */
async function ranAtFull(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

beforeEach(() => {
  midTurn = true;
  computerStop.mockClear();
  stopElsewhere.mockClear();
  removeQueued.mockClear();
  resetChosenTurns();
  resetLiveOutsiderTurns();
  holds = createTestDb();
  setContinuationHoldDb(holds);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  db = installPrograms([
    { id: 'key-a' },
    { id: 'key-b', row: { reach: 'own' } },
    { id: 'key-c', row: { reach: 'all' } },
    { id: 'key-ask', row: { reach: 'all', levelJson: levelJson('Ask first') } },
    { id: 'key-act', row: { reach: 'all', levelJson: levelJson('Act') } },
  ]);
  installRunRecord(db, {
    epoch: '01BOOTEPOCHRUNDOORS00000000',
    computer: () => ({ stop: computerStop, removeQueued, withdraw: () => {} }) as never,
    remote: {
      stopRun: stopElsewhere,
      placementOf: () => undefined,
      bindingOf: () => undefined,
      boundHere: () => true,
    } as never,
  });
  record = getRunRecord()!;
  report = createRunFactsSink(record.store).report;
  store = new AgentSendStore(db);
  const deps = {
    store,
    limits: new SendLimits(),
    port: () => record.port,
    chatHistory: async (sessionId: string) => histories.get(sessionId) ?? [],
    sentIdOf: (rowId: string) => rowId,
    // As boot wires them (`startup/steps/agent-persona-deps.ts`).
    fenceReply: (from: { agentId: string | null; chatId: string }, text: string) =>
      renderChatMessage({ agentName: 'Wren', chatTitle: null, ...from }, 'report', text).text,
    programName: (keyId: string) => keyId,
    agentName: () => 'Wren',
    holdsOutsideWords: chatHoldsOutsideText,
    callingChat: async (context) => {
      const chat = await callerChatOf(chatTurn, context);
      return chat.ok ? chat : undefined;
    },
    markChatRead: (chat, chatId) =>
      markCallerTurnWithSources(
        { sessionId: chat.chatId, identity: { agentPath: chat.agentPath } },
        chatReadSources(chatId),
        'runs.get'
      ),
  } as Partial<DirectSendDeps> as DirectSendDeps;
  registry = composeRegistry([{ name: 'runs', capabilities: runDoorCapabilities }], {
    logger: noopLogger,
    directSendDeps: deps,
  });
});

afterEach(() => {
  for (const runId of held.splice(0)) releaseRun(runId);
  histories.clear();
  uninstallRunRecord();
  installProgramReach(null);
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
});

describe('who may read a run (§9.5, P10)', () => {
  it('answers the starter, the person and an all-reach key; anyone else as no run at all', async () => {
    const chat = fresh('p10');
    const runId = ended(chat, ['Three things shipped.'], 'program:key-a');
    for (const who of ['key:key-a', 'person', 'key:key-c'] as const) {
      const { answer } = await call('runs.get', `dork:turn:${runId}`, as(who));
      expect(answer, who).toMatchObject({
        run: `dork:turn:${runId}`,
        chat: `dork:chat:${chat}`,
        status: 'ended',
        ending: 'completed',
        reply: { text: 'Three things shipped.', moreInChat: false },
      });
    }
    const unknown = await call('runs.get', ulid(), as('key:key-b'));
    expect(unknown.refused).toEqual(NO_RUN);
    expect((await call('runs.get', runId, as('key:key-b'))).refused).toEqual(unknown.refused);
    expect((await call('runs.get', runId, as('agent'))).refused).toEqual(unknown.refused);
    expect((await call('runs.halt', runId, as('key:key-b'))).refused).toEqual(unknown.refused);
  });

  it('reads a run no send started only for the person and an all-reach key', async () => {
    const runId = ended(fresh('other-origin'), ['Done.']);
    expect((await call('runs.get', runId, as('key:key-a'))).refused).toEqual(NO_RUN);
    expect((await call('runs.get', runId, as('person'))).answer?.status).toBe('ended');
    expect((await call('runs.get', runId, as('key:key-c'))).answer?.status).toBe('ended');
  });

  it('refuses a call no door named a caller for', async () => {
    const runId = queued(fresh('nobody'));
    expect((await call('runs.get', runId, {})).refused).toMatchObject({
      code: 'SEND_CALLER_UNIDENTIFIED',
    });
  });
});

describe('the reply (§9.1)', () => {
  it('is the last message of the run, with the rest left in the chat', async () => {
    const runId = ended(
      fresh('reply'),
      ['Looking now.', '', 'Three things shipped.'],
      'program:key-a'
    );
    const { answer } = await call('runs.get', runId, as('key:key-a'));
    expect(answer?.reply).toMatchObject({ text: 'Three things shipped.', moreInChat: true });
  });
});

describe('stopping a run (§9.6, P38, P44)', () => {
  it('cancels a queued run from the record and leaves the chat’s other waiting runs', async () => {
    const chat = fresh('halt');
    const first = queued(chat);
    const second = queued(chat);
    const { answer } = await call('runs.halt', first, as('key:key-a'));
    expect(answer).toEqual({ run: `dork:turn:${first}`, status: 'cancelled', stopped: true });
    expect(record.store.get(first)?.endingDetail.cancelledBecause).toBe('stopped_by_caller');
    expect(record.store.get(second)?.status).toBe('queued');
  });

  it.each([
    ['with no level', 'key-c', false],
    ['at Ask first', 'key-ask', false],
    ['at Act', 'key-act', true],
  ])(
    'answers an all-reach key %s by its level (%s stops others’ runs: %s)',
    async (_l, key, stops) => {
      const theirs = queued(fresh('theirs'));
      const own = queued(fresh('own'), `program:${key}`);
      const { answer, refused } = await call('runs.halt', theirs, as(`key:${key}`));
      if (stops) expect(answer?.stopped).toBe(true);
      else expect(refused).toMatchObject({ code: 'RUN_NOT_YOURS' });
      expect(record.store.get(theirs)?.status).toBe(stops ? 'cancelled' : 'queued');
      expect((await call('runs.halt', own, as(`key:${key}`))).answer?.stopped).toBe(true);
    }
  );

  it.each([
    ['this', null, computerStop, stopElsewhere],
    ['another', ELSEWHERE, stopElsewhere, computerStop],
  ])(
    'stops a running run on %s computer alone, naming its caller; the waiting runs stay in order (P45)',
    async (_where, owner, asked, notAsked) => {
      const chat = fresh('p45');
      const runId = ulid();
      holdRun(runId);
      held.push(runId);
      report({
        kind: 'started',
        runId,
        sessionId: chat,
        runtime: 'claude-code',
        runtimeTurnRef: 1,
        openedBy: 'runtime',
      });
      sentBy(runId, chat, 'program:key-a');
      if (owner) db.update(turnRuns).set({ ownerEpoch: owner }).where(eq(turnRuns.id, runId)).run();
      const waiting = [queued(chat), queued(chat)];
      const { refused } = await call('runs.halt', runId, as('key:key-ask'));
      expect(refused).toMatchObject({ code: 'RUN_NOT_YOURS' });
      expect(asked).not.toHaveBeenCalled();
      const { answer } = await call('runs.halt', runId, as('key:key-a'));
      expect(answer).toEqual({ run: `dork:turn:${runId}`, status: 'running', stopped: true });
      expect(asked).toHaveBeenCalledOnce();
      expect(asked.mock.calls[0]).toContain(runId);
      expect(notAsked).not.toHaveBeenCalled();
      const run = record.store.get(runId)!;
      expect(run.ending).toBe('stopped');
      expect(run.endingDetail.stopRequests).toMatchObject([
        { via: 'stop', by: 'dork:program:key-a', outcome: 'acked' },
      ]);
      expect(removeQueued).not.toHaveBeenCalled();
      const left = record.port.list(chat).filter((r) => r.status === 'queued');
      expect(left.map((r) => r.id)).toEqual(waiting);
    }
  );

  it('asks a run still launching to stop once it starts, and says nothing stopped yet (P44)', async () => {
    const runId = queued(fresh('live'));
    const { store: runs } = record;
    // Held, as a launch under way is, so it is not retired as dead.
    holdRun(runId);
    held.push(runId);
    runs.move(runs.get(runId)!, 'starting', runs.lease());
    const { answer } = await call('runs.halt', runId, as('person'));
    expect(answer).toEqual({
      run: `dork:turn:${runId}`,
      status: 'starting',
      stopped: false,
      note: 'It is still starting. It will be stopped once it has started.',
    });
    expect(computerStop).not.toHaveBeenCalled();
    expect(runs.get(runId)?.endingDetail.stopRequests).toMatchObject([
      { via: 'stop', by: 'dork:person:owner-1' },
    ]);
  });

  it('takes back a run whose launch was lost, so it never runs', async () => {
    const runId = queued(fresh('lost'));
    const { store: runs } = record;
    // Nobody holds it: its launch died with its process.
    runs.move(runs.get(runId)!, 'starting', runs.lease());
    const { answer } = await call('runs.halt', runId, as('person'));
    expect(answer).toEqual({ run: `dork:turn:${runId}`, status: 'cancelled', stopped: true });
  });

  it('answers an ended run its status and changes nothing', async () => {
    const runId = ended(fresh('over'), ['Done.'], 'program:key-a');
    const { answer } = await call('runs.halt', runId, as('key:key-a'));
    expect(answer).toEqual({ run: `dork:turn:${runId}`, status: 'ended', stopped: false });
  });
});

describe('an agent reading a reply (P43, P50)', () => {
  const markedAfter = (reader: string) => marksHold(marksOf(reader, READER_PATH));

  it.each([
    ['held words from outside before a clean run', true],
    ['only ever held the team’s words', false],
  ])('reads it fenced, and is marked only when its chat %s', async (_name, outside) => {
    const chat = fresh('agent-read');
    // Born in this process, so its whole history is known.
    holds
      .insert(sessionMetadata)
      .values({ sessionId: chat, createdAt: new Date().toISOString() })
      .run();
    await ranAtFull(chat);
    if (outside) markRunningTurnOutsider(chat, AGENT_PATH, { kind: 'web', tool: 'WebFetch' });
    const runId = ended(chat, ['Three things shipped.'], `agent:${READER_ID}`);
    const reader = fresh('reader');
    await ranAtFull(reader);
    const { answer } = await call('runs.get', runId, as('agent', reader));
    const { text, outsideWords } = answer?.reply as { text: string; outsideWords: boolean };
    expect(outsideWords).toBe(outside);
    expect(text).toContain('Three things shipped.');
    expect(text).toContain('A message from a teammate agent');
    expect(markedAfter(reader)).toBe(outside);
  });

  it('answers a token whose chat is not mid-turn, fenced, and marks no chat', async () => {
    const chat = fresh('agent-late');
    await ranAtFull(chat);
    markRunningTurnOutsider(chat, AGENT_PATH, { kind: 'web', tool: 'WebFetch' });
    const runId = ended(chat, ['Three things shipped.'], `agent:${READER_ID}`);
    const other = fresh('reader-late');
    await ranAtFull(other);
    midTurn = false;
    const { answer } = await call('runs.get', runId, as('agent', other));
    expect(answer?.reply).toMatchObject({ outsideWords: true });
    expect((answer?.reply as { text: string }).text).toContain('A message from a teammate agent');
    expect(markedAfter(other)).toBe(false);
  });
});
