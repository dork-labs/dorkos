/**
 * @vitest-environment node
 *
 * The DorkOS tool calls a remote turn's background work makes after the turn
 * ended (spec `computer-side-starts-alone` §5.1; spec `space-computer-contract`
 * §5.6): the home decides each at the level and marks it held the run to as the
 * turn ended, and only while it still lets that item go on. The home as startup
 * composes it, and a computer on the wire (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, PermissionStop } from '@dorkos/shared/agent-runtime';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { configManager } from '../../../services/core/config-manager.js';
import { remoteRunRules } from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { callIsMarked } from '../../../services/core/turn-power/running-turn-marks.js';
import { resetLiveOutsiderTurns } from '../../../services/core/turn-power/live-outsider-turns.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { stopRemoteRun } from '../../../services/runs/remote-runs/remote-run-face.js';
import {
  addOutsiderMark,
  runCarriesOutsiderMark,
} from '../../../services/runs/turn-levels/run-marks.js';
import { createRunTurnLevels } from '../../../services/runs/turn-levels/run-turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { ulid } from 'ulidx';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const ITEM = 'agent-helper-made-up-1';
const TEAMMATE = [{ roomId: 'room-made-up', authorId: 'member-made-up' }];

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register({
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    getInternalSessionId: () => undefined,
    renameSession: async () => undefined,
  } as unknown as AgentRuntime);
}, 60_000);
afterEach(() => {
  home.onTool = undefined;
  home.retire();
  home.toolsRun.length = 0;
  home.decidedAt.length = 0;
});
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

/** Every agent's Files & commands level until a person sets its own. */
function everyAgentAt(stop: PermissionStop) {
  configManager.set('runtimes', { ...configManager.get('runtimes'), defaultTrustStop: stop });
}

type Said = { runId: string; chat: string; agentId: string };

/** The computer's helper, or its main thread with no `item`, calls the home's one tool. */
async function calls(box: LinkedBox, said: Said, item?: string) {
  const answer = await home.answer(
    box.call({
      op: 'tools.call',
      agentId: said.agentId,
      sessionId: said.chat,
      runId: said.runId,
      tool: 'probe_read',
      input: { name: 'ledger' },
      marks: {},
      ...(item ? { backgroundWorkId: item } : {}),
    } as unknown as RelayCall)
  );
  return JSON.stringify(answer);
}

const frozen = (runId: string) => createRunTurnLevels(getRunRecord()!.store).of(runId);

describe('a helper’s call after its remote turn ended', () => {
  it('runs at the level the home held the run to, and is counted and logged with its computer', async () => {
    everyAgentAt('ask');
    const { a, agentId } = await home.twoComputers();
    const said = await home.turn(a, agentId, { background: ITEM });
    expect(frozen(said.runId)?.level).toEqual(levelOfMode(MODES, 'default'));

    await calls(a, said, ITEM);

    expect(home.toolsRun).toEqual(['ledger']);
    expect(home.decidedAt).toEqual([
      {
        facts: expect.objectContaining({
          chosenFull: false,
          ceilinged: true,
          runningMode: 'default',
        }),
        marked: false,
      },
    ]);
    expect(frozen(said.runId)?.backgroundCalls).toBe(1);
    expect(home.helperRows(said.runId)).toEqual([
      expect.objectContaining({ via: 'computer', hostId: expect.stringContaining(a.hostId) }),
    ]);
  });

  it.each([
    {
      what: 'is a marked turn’s once the run read outside words',
      marked: true,
      marks: { outsider: true as const },
      mark: (runId: string): void => void addOutsiderMark(getRunRecord()!.store, runId),
    },
    {
      what: 'is not one for a teammate’s chain, as on the home, and never counts as Full',
      marked: false,
      marks: { teammate: TEAMMATE },
      mark: (runId: string): void => remoteRunRules()!.addMarks(runId, { teammate: TEAMMATE }),
    },
  ])('$what, though the computer says nothing', async ({ marked, marks, mark }) => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    await home.answer(a.background(said, ITEM));
    mark(said.runId);
    await home.answer(a.fact({ kind: 'ended', runId: said.runId, ending: 'completed' } as never));

    const asMarked: boolean[] = [];
    home.onTool = (chat) => void asMarked.push(callIsMarked(chat));
    await calls(a, said, ITEM);

    expect(asMarked).toEqual([marked]);
    expect(frozen(said.runId)?.marks).toEqual(marks);
    expect(home.decidedAt).toEqual([
      { facts: expect.objectContaining({ chosenFull: false, ceilinged: true }), marked },
    ]);
  });

  it.each([
    {
      when: 'the agent’s level was lowered since',
      then: async () => everyAgentAt('ask'),
    },
    {
      when: 'a person stopped that item',
      then: async (box: LinkedBox, said: Said) => {
        const rules = remoteRunRules()!;
        expect(rules.letsGoOn(said.runId, ITEM)).toBe(true);
        void stopRemoteRun(getRunRecord()!.store, said.runId, ITEM);
        await home.settle();
      },
    },
  ])('is refused, and runs nothing, once $when', async ({ then }) => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = await home.turn(a, agentId, { background: ITEM });
    await then(a, said);
    expect(await calls(a, said, ITEM)).toContain('not_your_run');
    expect(home.toolsRun).toEqual([]);
  });

  it('is refused for an item the run never registered', async () => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = await home.turn(a, agentId, { background: ITEM });
    expect(await calls(a, said, 'agent-helper-made-up-2')).toContain('not_your_run');
    expect(home.toolsRun).toEqual([]);
  });
});

describe('a helper that reads outside words once its turn is over', () => {
  /** Its computer reports the read, on the turn that left it running. */
  const reads = (box: LinkedBox, { runId, agentId }: Said) =>
    home.answer(
      box.call({
        op: 'records.put',
        id: ulid(),
        bootId: box.bootId,
        record: {
          kind: 'mark_raised',
          actor: { kind: 'agent', agentId },
          at: Date.now(),
          runId,
          raised: { mark: 'outsider' },
        },
      } as unknown as RelayCall)
    );
  const typed = {
    launcher: { kind: 'person' },
    chatBox: { window: 'window-made-up' },
  } as never;

  it.each([
    { when: 'before a person’s message, marks itself and not their turn', during: false },
    { when: 'while a person’s turn runs, marks both', during: true },
  ])('$when', async ({ during }) => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = await home.turn(a, agentId, { background: ITEM });
    if (!during) await reads(a, said);
    const next = home.say(agentId, 'Now sweep.', said.chat, typed);
    await home.begin(a, next);
    if (during) await reads(a, said);
    await home.pass(1_000);
    const { store } = getRunRecord()!;
    expect(runCarriesOutsiderMark(store, next.runId)).toBe(during);
    expect(a.rules.validCopy(next.runId)?.copy.rules.marks.outsider).toBe(during);
    // Beside a newer turn its own calls are refused, marked or not; once that is over they are a
    // marked turn's.
    expect(await calls(a, said, ITEM)).toContain('not_your_run');
    await home.answer(a.fact({ kind: 'ended', runId: next.runId, ending: 'completed' } as never));
    expect(await calls(a, said, ITEM)).toContain('ledger');
    expect(home.decidedAt).toMatchObject([{ marked: true }]);
  });
});

describe('a call in a remote turn that started marked', () => {
  it('is a marked turn’s though the computer says it raised nothing, also after the home restarts', async () => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.', undefined, {
      carriedMarks: { outsider: true },
    });
    await home.begin(a, said);
    await calls(a, said);
    // What a restarted home has: its rows, and nothing it kept in memory.
    resetLiveOutsiderTurns();
    await calls(a, said);
    expect(home.decidedAt.map(({ marked }) => marked)).toEqual([true, true]);
  });

  it('leaves the same agent’s clean turn as it was', async () => {
    everyAgentAt('autonomy');
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    await calls(a, said);
    expect(home.decidedAt.map(({ marked }) => marked)).toEqual([false]);
  });
});
