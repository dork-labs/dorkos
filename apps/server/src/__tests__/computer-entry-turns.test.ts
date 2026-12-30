/**
 * A real turn on the real computer entry, sent by a real home end over the
 * wire (W20 S2): the copy, `turn.start`, the facts and the status lists, a
 * native ask answered once, a stop, and a start that cannot be saved. Only the runtime and the socket are
 * fakes, and the agent's folder comes in as test ports until S4.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { hashApprovalInput } from '@dorkos/shared/approval-text';
import { wireOriginOf, type RunFact } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { env } from '../env.js';
import { openComputerDb, startComputer, type ComputerEntry } from '../computer-entry.js';
import { peekProjector } from '../services/session/session-state-projector.js';
import { turnFacts } from '../services/session/turn-port/facts.js';
import { AGENT } from '../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { turnStartOf } from '../services/core/hub-relay/__tests__/wire-turns-parts.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { createSpaceDouble } from '../startup/compose/__tests__/space-double.js';
import type { ComputerWireOptions } from '../startup/compose/computer-wire.js';
import { TestHome } from './fixtures/computer-entry-wire/home.js';

const INPUT = JSON.stringify({ command: 'ls /tides' });
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const savedBoundary = env.DORKOS_BOUNDARY;

let root: string;
let agentHome: string;
let runtime: FakeAgentRuntime;
let home: TestHome;
let entry: ComputerEntry;
let agentPorts: NonNullable<ComputerWireOptions['agentPorts']>;
/** Every message the runtime was given the words of. */
let heard: string[];
/** How long each lease the home grants lasts. */
let leaseMs = 300_000;
/** Lets the runtime's turn finish. */
let finish: () => void;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'computer-entry-')));
  agentHome = join(root, 'agents', 'tide-reader');
  mkdirSync(join(root, 'dork'), { recursive: true });
  mkdirSync(agentHome, { recursive: true });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;

  heard = [];
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const turn = async function* (words: string): AsyncGenerator<StreamEvent> {
    heard.push(words);
    yield {
      type: 'approval_required',
      data: {
        toolCallId: 'ask-tide',
        toolName: 'Bash',
        input: INPUT,
        timeoutMs: 600_000,
        startedAt: Date.now(),
        hasSuggestions: false,
      },
    };
    await finished;
    yield { type: 'done', data: {} };
  };
  // Twice: a start that could not be saved uses the first up without running it.
  runtime = new FakeAgentRuntime('test-mode').withScenarios([turn, turn]);
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.approveTool.mockReturnValue(true);

  home = new TestHome(generateKeyPairSync('ed25519').privateKey, join(root, 'dork'));
  home.leaseMs = leaseMs;
  await home.pin();
  const { agents, agentFacts, spaceTurns, turnStartHooks } = createSpaceDouble({
    id: AGENT,
    name: 'tide-reader',
    home: agentHome,
  }).ports;
  agentPorts = { agents, agentFacts, spaceTurns, turnStartHooks };
  entry = await startComputer({
    home: 'wire',
    wire: { connect: home.connect, agentPorts },
    dorkHome: join(root, 'dork'),
    port: 0,
    runtimes: [runtime],
    onRefused: 'throw',
  });
  await vi.waitFor(() => expect(home.status()).toBeDefined(), 10_000);
  await home.syncAgent();
  await home.leased();
});

afterEach(async () => {
  finish();
  home.close();
  await entry.stop();
  mutableEnv.DORKOS_BOUNDARY = savedBoundary;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const kinds = (runId: string) => home.facts(runId).map((fact) => fact.kind);

describe('a turn the home starts on an agent computer', () => {
  it('runs once, shows in the status, takes its ask’s answer once, and is let go when it ended', async () => {
    const runId = ulid();
    expect(await home.start(runId, agentHome)).toEqual({ refused: 'rules_missing' });
    await home.putCopy(runId);
    expect(await home.start(runId, agentHome)).toEqual({ accepted: true });

    await vi.waitFor(() => expect(home.status()?.asks).toHaveLength(1), 10_000);
    expect(home.status()).toMatchObject({
      held: [{ runId }],
      chats: [
        { sessionId: turnStartOf(runId).run.sessionId, runtimeType: 'test-mode', cwd: agentHome },
      ],
      asks: [{ runId, askId: 'ask-tide' }],
    });
    expect(await home.start(runId, agentHome)).toEqual({ refused: 'already_held' });

    const answer = (inputDigest: string) =>
      home.control({
        op: 'turn.answer',
        runId,
        askId: 'ask-tide',
        inputDigest,
        response: { kind: 'tool', approved: true },
      });
    expect(await answer(hashApprovalInput('{"command":"rm"}'))).toEqual({ ok: false });
    expect(runtime.approveTool).not.toHaveBeenCalled();
    expect(await answer(hashApprovalInput(INPUT))).toEqual({ ok: true });
    expect(await answer(hashApprovalInput(INPUT))).toEqual({ ok: false });
    expect(runtime.approveTool).toHaveBeenCalledTimes(1);

    finish();
    await vi.waitFor(() => expect(kinds(runId).at(-1)).toBe('ended'), 10_000);
    expect(kinds(runId)).toEqual([
      'started',
      'delivered',
      'waiting_on_person',
      'resumed_from_person',
      'ended',
    ]);
    await vi.waitFor(
      () => expect(home.status()).toMatchObject({ held: [], chats: [], asks: [] }),
      10_000
    );
    expect(runtime.sendMessage).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('runs a to-do, in a chat of its own or the Direct chat, only as the home’s to-dos are sent', async () => {
    const todo = {
      origin: { kind: 'chat-message' },
      wireOrigin: wireOriginOf({ kind: 'chat-message' }),
      unattended: true,
      permissionCeiling: 'runtime-default',
    } as const;
    const send = async (over: Parameters<TestHome['start']>[3]) => {
      const runId = ulid();
      const sessionId = randomUUID();
      await home.putCopy(runId, { sessionId });
      return home.start(runId, agentHome, false, { ...todo, sessionId, ...over });
    };
    const askedByRef = 'dork:todo:01KJXYKJYW4N8QGQ5W4GB6YA02';
    // Attended, or marked in the Direct chat, it is no to-do's start.
    const refused = expect.objectContaining({ code: 'internal' });
    expect(await send({ unattended: undefined })).toEqual(refused);
    expect(await send({ askedByRef, carriedMarks: { outsider: true } })).toEqual(refused);
    expect(heard).toEqual([]);

    expect(await send({ carriedMarks: { outsider: true } })).toEqual({ accepted: true });
    expect(await send({ askedByRef })).toEqual({ accepted: true });
    await vi.waitFor(() => expect(heard).toHaveLength(2), 10_000);
    // The one made from outside words begins marked; the other doesn't.
    expect(runtime.sendMessage.mock.calls.map(([, , opts]) => opts?.carriedMarks)).toEqual([
      { outsider: true },
      undefined,
    ]);
  }, 30_000);

  it('stops at the home’s word, and the run ends as stopped', async () => {
    const runId = ulid();
    runtime.interruptQuery.mockImplementation(async () => {
      finish();
      return { outcome: 'acked', runtime: 'test-mode' };
    });
    await home.putCopy(runId);
    await home.start(runId, agentHome);
    await vi.waitFor(() => expect(kinds(runId)).toContain('delivered'), 10_000);

    expect(await home.control({ op: 'turn.stop', runId })).toMatchObject({ outcome: 'acked' });
    await vi.waitFor(
      () => expect(home.facts(runId).at(-1)).toMatchObject({ kind: 'ended', ending: 'stopped' }),
      10_000
    );
  }, 30_000);

  it('sends no words when the home’s stop lands while the runtime gets ready', async () => {
    let ready!: () => void;
    const gotReady = new Promise<void>((resolve) => (ready = resolve));
    runtime.sendMessage.mockImplementation(async function* (_chat, words, opts) {
      await gotReady;
      await opts?.dispatchHold?.proceed();
      heard.push(words);
      yield { type: 'done', data: {} };
    });
    const runId = ulid();
    await home.putCopy(runId);
    // Answered once the runtime says whether it can start.
    const started = home.start(runId, agentHome);
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledOnce(), 10_000);

    const stopped = home.control({ op: 'turn.stop', runId });
    // Time for the stop to land: it is the runtime that keeps the turn waiting.
    await new Promise((resolve) => setTimeout(resolve, 100));
    ready();
    expect(await stopped).toMatchObject({ outcome: 'not-running' });
    await started;
    await vi.waitFor(() => expect(home.status()).toMatchObject({ held: [], owed: [] }), 10_000);
    expect(heard).toEqual([]);
    expect(home.facts(runId)).toEqual([]);
  }, 30_000);

  it.each(['with the handshake', 'without the handshake', 'as a compact'])(
    'never gives the runtime a turn whose start could not be saved (%s), and the home may send it again',
    async (how) => {
      const compact = how === 'as a compact';
      runtime.executeCommandIntent.mockImplementation(async function* () {
        heard.push('/compact');
        yield { type: 'done', data: {} };
      });
      if (how === 'without the handshake') Object.assign(runtime, { switchWhenReady: undefined });
      const runId = ulid();
      const { $client: disk } = openComputerDb(join(root, 'dork', 'dork.db'));
      disk.exec(
        `CREATE TRIGGER no_room BEFORE INSERT ON computer_outbox WHEN NEW.body LIKE '%"started"%'
         BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`
      );
      try {
        await home.putCopy(runId);
        await home.start(runId, agentHome, compact);
        const chat = turnStartOf(runId).run.sessionId;
        // The turn ends, with a plain error in its chat.
        await vi.waitFor(
          () => expect(peekProjector(chat)?.getStatus().lifecycle).toBe('error'),
          10_000
        );
        expect(peekProjector(chat)!.getStatus().lastError?.message).toMatch(
          /didn’t reach your agent/u
        );
        expect(heard).toEqual([]);

        // The home sees it neither held nor owed, and hears of no turn.
        await vi.waitFor(() => expect(home.status()).toMatchObject({ held: [], owed: [] }), 10_000);
        expect(home.facts(runId)).toEqual([]);
        disk.exec('DROP TRIGGER no_room');
        await vi.waitFor(
          async () =>
            expect(await home.start(runId, agentHome, compact)).toEqual({ accepted: true }),
          10_000
        );
        await vi.waitFor(() => expect(heard).toHaveLength(1), 10_000);
        expect(kinds(runId)[0]).toBe('started');
      } finally {
        disk.close();
      }
    },
    30_000
  );

  it('lets a run go when the commit of its start fails, and takes it when the home sends it again', async () => {
    const runId = ulid();
    const { $client: disk } = openComputerDb(join(root, 'dork', 'dork.db'));
    disk.exec(`CREATE TABLE tide_parent (id TEXT PRIMARY KEY);
      CREATE TABLE tide_child (p TEXT REFERENCES tide_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER no_room AFTER INSERT ON computer_outbox WHEN NEW.body LIKE '%"started"%'
      BEGIN INSERT INTO tide_child VALUES ('none'); END`);
    try {
      await home.putCopy(runId);
      await home.start(runId, agentHome, false);
      const chat = turnStartOf(runId).run.sessionId;
      await vi.waitFor(
        () => expect(peekProjector(chat)?.getStatus().lifecycle).toBe('error'),
        10_000
      );
      await vi.waitFor(() => expect(home.status()).toMatchObject({ held: [], owed: [] }), 10_000);
      expect(heard).toEqual([]);
      expect(home.facts(runId)).toEqual([]);
      disk.exec('DROP TRIGGER no_room');
      expect(await home.start(runId, agentHome, false)).toEqual({ accepted: true });
      await vi.waitFor(() => expect(kinds(runId)).toContain('delivered'), 10_000);
      expect(heard).toHaveLength(1);
    } finally {
      disk.close();
    }
  }, 30_000);
});

describe('an agent whose runner lease ended here', () => {
  beforeAll(() => void (leaseMs = 4_000));
  afterAll(() => void (leaseMs = 300_000));

  it('has no start taken, and its run’s copy decides nothing', async () => {
    const runId = ulid();
    await home.putCopy(runId);
    expect(await home.start(runId, agentHome)).toEqual({ accepted: true });
    await vi.waitFor(() => expect(home.status()?.asks).toHaveLength(1), 3_000);
    // No status is answered with a lease from here on.
    home.leaseMs = 0;
    const next = ulid();
    await vi.waitFor(
      async () =>
        expect(await home.start(next, agentHome)).toEqual({ refused: 'not_this_computer' }),
      10_000
    );
    const answer = {
      op: 'turn.answer',
      runId,
      askId: 'ask-tide',
      inputDigest: hashApprovalInput(INPUT),
      response: { kind: 'tool', approved: true },
    } as const;
    expect(await home.control(answer)).toEqual({ ok: false });
    expect(runtime.approveTool).not.toHaveBeenCalled();
    expect(heard).toHaveLength(1);
  }, 30_000);
});

describe('the gate on real runtimes', () => {
  it.each(['claude-code', 'codex', 'opencode', 'doe', 'one-nobody-knows'])(
    'refuses to start with %s, with every port S4 fills filled',
    async (type) => {
      vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
      await expect(
        startComputer({
          home: 'wire',
          wire: { connect: home.connect, agentPorts },
          dorkHome: join(root, 'other'),
          port: 0,
          runtimes: [new FakeAgentRuntime('test-mode'), new FakeAgentRuntime(type)],
          onRefused: 'throw',
        })
      ).rejects.toThrow(`can’t run ${type} for its home yet`);
    }
  );

  it.each([
    ['words', 'claude-code', false],
    ['a compact', 'claude-code', true],
    ['words', 'one-nobody-knows', false],
  ])(
    'refuses %s while a runtime off the list (%s) is here, holding nothing and sending nothing',
    async (_what, type, compact) => {
      const real = new FakeAgentRuntime(type);
      runtimeRegistry.register(real);
      const runId = ulid();
      await home.putCopy(runId);
      expect(await home.start(runId, agentHome, compact)).toMatchObject({ code: 'internal' });
      for (const one of [real, runtime]) {
        expect(one.sendMessage).not.toHaveBeenCalled();
        expect(one.executeCommandIntent).not.toHaveBeenCalled();
      }
      expect(heard).toEqual([]);
      expect(home.status()?.held).toEqual([]);
    }
  );

  it('ends a turn such a runtime opens itself, and holds nothing for it', async () => {
    const real = new FakeAgentRuntime('claude-code');
    const live = ['tide-chat', 'other-chat'];
    const endSessionsWhere = vi
      .spyOn(real, 'endSessionsWhere')
      .mockImplementation(async (belongs) =>
        live.filter((sessionId) => belongs({ sessionId, cwd: undefined }))
      );
    runtimeRegistry.register(real);
    const runId = ulid();
    const report = (fact: RunFact) => turnFacts()!.report(fact);
    const started = {
      kind: 'started',
      runId,
      sessionId: 'tide-chat',
      openedBy: 'runtime',
      runtime: 'claude-code',
      runtimeTurnRef: 1,
    } as const;
    expect(() => report(started)).toThrow(/for its home yet/u);
    report({ kind: 'ended', runId, ending: 'completed' });
    expect(await endSessionsWhere.mock.results[0]!.value).toEqual(['tide-chat']);
    // The next status, after the facts would have gone.
    await home.syncAgent();
    expect(home.status()).toMatchObject({ held: [], owed: [] });
    expect(home.facts(runId)).toEqual([]);
  });
});
