/**
 * The turn taker over this computer's real rules copies, held runs and
 * dispatcher feed (W20 S2). Only the turn port's face, the runtime and the two
 * clocks are stand-ins.
 */
import { vi, type Mock } from 'vitest';
import type { AgentRuntime, LiveSessionRef } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { RunFact, TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { RulesCopy } from '@dorkos/shared/wire/rules';
import type { TurnControlRequest, TurnRequestFrame, TurnStartRun } from '@dorkos/shared/wire/turns';
import { ComputerRules } from '../../rules-copy/computer-rules.js';
import {
  COMPUTER,
  RULES,
  RUN,
  copyOf,
  homeKey,
  signed,
} from '../../rules-copy/__tests__/rules-fixture.js';
import { HeldTurns } from '../held-turns.js';
import { LiveRules, type LiveRulesDeps } from '../live-rules.js';
import { UnsendableError } from '../outbox/outbox-sink.js';
import { rulesHolderFeed } from '../rules-holder-feed.js';
import { StartPrompts } from '../start-prompts.js';
import { TurnTaker, type PendingAsk, type TurnTakerDeps } from '../turn-taker.js';
import { wireDispatcherFeed } from '../wire-dispatcher-feed.js';

export const CHAT = copyOf().sessionId;
export const RUNTIME = 'test-mode';
/** The run's one send, as the registration seam names it. */
export const SEND = {
  computerId: 'local',
  runId: RUN,
  sessionId: CHAT,
  permissionCeiling: RULES.level,
  unattended: false,
};

/** One computer's turn taker, and what its stand-ins saw. */
export function takerParts() {
  const key = homeKey();
  const clock = { steady: 0, wall: Date.now() };
  const rules: ComputerRules = new ComputerRules({
    pin: () => ({ hubKey: key.raw, computerId: COMPUTER }),
    agents: { holds: () => true },
    leases: { holds: () => true },
    disk: { write: async () => undefined, remove: async () => undefined },
    landed: (runId) => live.check(runId),
    steady: () => clock.steady,
    wall: () => clock.wall,
  });
  const facts: RunFact[] = [];
  /** While `full`, the outbox takes nothing; a fact of the `unsendable` kind it never takes. */
  const disk: { full: boolean; unsendable?: RunFact['kind'] } = { full: false };
  /** Told of each run its home can never hear of. */
  const lost = vi.fn<() => void>();
  const turns = new HeldTurns({
    rules,
    report: (fact) => {
      if (fact.kind === disk.unsendable) throw new UnsendableError('A fact', 'it does not parse');
      if (disk.full) throw new Error('database or disk is full');
      facts.push(fact);
    },
    saved: (runId, kind) => facts.some((fact) => fact.kind === kind && fact.runId === runId),
    chatKeyOf: (id) => id,
    marksOwed: () => false,
    lost,
  });
  const feed = wireDispatcherFeed(turns);
  const face = {
    start: vi.fn<(run: TurnStartRequest) => Promise<TurnStartAnswer>>(async () => ({
      accepted: true,
    })),
    stop: vi.fn<(runId: string, item?: string) => Promise<InterruptReceipt | undefined>>(
      async () => undefined
    ),
    answer: vi.fn(async () => true),
    withdraw: vi.fn(() => false),
  };
  /** The chats this computer's one runtime holds live. */
  const liveChats = new Set<string>();
  const runtime: ReturnType<TurnTakerDeps['runtimes']>[number] & {
    endSessionsWhere: Mock<AgentRuntime['endSessionsWhere']>;
  } = {
    type: RUNTIME,
    getInternalSessionId: () => undefined,
    endSessionsWhere: vi.fn(async (belongs: (session: LiveSessionRef) => boolean) =>
      [...liveChats].filter(
        (sessionId) => belongs({ sessionId, cwd: undefined }) && liveChats.delete(sessionId)
      )
    ),
    getSessionWarmth: (sessionId: string) => (liveChats.has(sessionId) ? 'warm' : 'cold'),
  };
  /** Another runtime on this computer, which holds none of the chats. */
  const other = { ...runtime, type: 'test-other', endSessionsWhere: async () => [] };
  const asks: PendingAsk[] = [];
  /** The operating system's half: the roots it is asked to end, and whether all were gone. */
  const endProcesses = vi.fn<TurnTakerDeps['endProcesses']>(async (_roots, endChat) => {
    await endChat();
    return true;
  });
  const listProcesses = vi.fn<TurnTakerDeps['listProcesses']>((roots) => roots);
  const refusal = vi.fn<TurnTakerDeps['refusal']>(() => undefined);
  const prompts = new StartPrompts();
  const taker = new TurnTaker(
    {
      face: () => face,
      runtimes: () => [other, runtime],
      refusal,
      listProcesses,
      endProcesses,
      asksOf: (chat) => (chat === CHAT ? asks : []),
      cwdOf: () => '/tides',
      chatKeyOf: (id) => id,
    },
    { rules, turns, prompts, askStop: feed.askStop }
  );
  /** What the chat's held objects were given. */
  const raise = vi.fn<LiveRulesDeps['raise']>();
  /** What each chat is held to, as a turn of it is built or its copy says more. */
  const held = vi.fn<LiveRulesDeps['held']>();
  const live: LiveRules = new LiveRules({
    rules,
    turns,
    raise,
    held,
    stop: (runId) => taker.stopRun(runId),
  });
  const ask = (request: TurnStartRun | TurnControlRequest) =>
    new Promise<RelayComputerFrame>((emit) =>
      taker.handle({ type: 'request', id: 'r1', request } as TurnRequestFrame, emit)
    );
  return {
    key,
    clock,
    rules,
    facts,
    disk,
    lost,
    turns,
    feed,
    face,
    live: liveChats,
    /** The check on each running turn's copy. */
    liveRules: live,
    raise,
    held,
    runtime,
    listProcesses,
    endProcesses,
    refusal,
    prompts,
    asks,
    taker,
    holder: rulesHolderFeed(rules, turns, live, (id) => id),
    /** The home signs a copy for a run and puts it here. */
    put: (over: Partial<RulesCopy> = {}) => rules.put(signed(key.privateKey, copyOf(over))),
    /** One request's `result` body. */
    async serve(request: TurnStartRun | TurnControlRequest): Promise<unknown> {
      const answer = await ask(request);
      if (answer.type !== 'result') throw new Error(`refused: ${JSON.stringify(answer)}`);
      return answer.body;
    },
    ask,
    /** The run's turn starts, as the dispatcher reports it. */
    started(runId = RUN, openedBy: 'caller' | 'runtime' = 'caller') {
      turns.report({
        kind: 'started',
        runId,
        sessionId: CHAT,
        openedBy,
        runtime: RUNTIME,
        runtimeTurnRef: 1,
      });
      liveChats.add(CHAT);
    },
  };
}
