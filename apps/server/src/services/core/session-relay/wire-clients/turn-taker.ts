/**
 * The turn taker: an agent computer's own handler of `turn.start`,
 * `turn.stop`, `turn.answer` and `sessions.end` (spec
 * `space-computer-contract` §5.2, §5.6, step W20 S2). It starts and stops
 * turns through this computer's face of the turn port and decides only what
 * the home cannot:
 *
 * - **A start** runs only under a valid copy the home signed for this run, its
 *   agent and its chat, once per run and boot, and one at a time per chat.
 * - **A stop** (O9) is the face's; when the runtime confirms nothing in
 *   {@link STOP_WAIT_MS}, the chat's processes are ended here. When that can't
 *   be confirmed either, the run loses its rules for good: it stays held, and
 *   nothing it asks for is allowed.
 * - **An answer** is applied once, only to an ask this computer sees pending in
 *   that run's own turn, over the exact input this computer holds, and only
 *   while the run's copy decides.
 * - **The chats' end** goes through each runtime's own `endSessionsWhere`.
 *
 * It reads runtimes, asks and the face through the narrow ports of
 * {@link TurnTakerDeps}, which `startup/compose/computer-wire.ts` fills.
 *
 * @module services/core/session-relay/wire-clients/turn-taker
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { hashApprovalInput } from '@dorkos/shared/approval-text';
import type { OwnedProcess } from '@dorkos/shared/running-chats';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import {
  RelayRequestIdSchema,
  RelaySessionIdSchema,
  type RelayComputerFrame,
  type RelayError,
} from '@dorkos/shared/session-relay';
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import type { TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { AGENT_COMPUTER_MAX_TURNS } from '@dorkos/shared/wire/limits';
import {
  ComputerPathSchema,
  RuntimeTypeSchema,
  type ComputerStatusRuns,
} from '@dorkos/shared/wire/status';
import type {
  SessionsEndRequest,
  TurnAnswerRequest,
  TurnRequestFrame,
  TurnStartRun,
  TurnStopRequest,
} from '@dorkos/shared/wire/turns';
import { logger } from '../../../../lib/logger.js';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import type { HeldTurn, HeldTurns } from './held-turns.js';
import { strictestOf } from './rules-holder-feed.js';
import type { StartPrompts } from './start-prompts.js';

/** How long a stop waits for its runtime before the chat's processes are ended (O9). */
const STOP_WAIT_MS = 10_000;

/**
 * How long ending the chat's processes may take before the stop is `unconfirmed`. Claude Code's
 * own longest ending is 13 seconds, what is left gets 2 more, and the home waits 30 for it all.
 */
const END_WAIT_MS = 17_000;

/** The turn requests it serves, named in `hello`. */
const TURN_FEATURES = [
  'turn.start',
  'turn.start.run',
  'turn.stop',
  'turn.answer',
  'sessions.end',
] as const satisfies readonly AgentComputerFeature[];

/** The answer to a request that failed here. */
const FAILED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'This computer could not do that.',
};

/** This computer's face of the turn port, as the taker uses it. */
export interface TakerFace {
  start(request: TurnStartRequest): Promise<TurnStartAnswer>;
  stop(runId: string, backgroundWorkId?: string): Promise<InterruptReceipt | undefined>;
  answer?(runId: string, askId: string, response: TurnAnswer): Promise<boolean> | undefined;
  withdraw(runId: string): boolean;
}

/** A runtime, as the taker ends its chats and names them. */
type TakerRuntime = Pick<
  AgentRuntime,
  | 'type'
  | 'endSessionsWhere'
  | 'getInternalSessionId'
  | 'getSessionWarmth'
  | 'holdsBackgroundWork'
  | 'isTurnOpen'
  | 'processesOf'
>;

/** An approval a chat waits on: its id, and the tool input exactly as the runtime sent it. */
export interface PendingAsk {
  id: string;
  input: string;
}

/** What the turn taker is built on. */
export interface TurnTakerDeps {
  /** This computer's face; `undefined` before the entry built it. */
  face(): TakerFace | undefined;
  /** Every runtime this computer runs. */
  runtimes(): readonly TakerRuntime[];
  /** Why no turn may run here at all, or `undefined`. */
  refusal(): string | undefined;
  /** Processes and everything they started, as the system lists them now, or `undefined` when it can't. */
  listProcesses(roots: readonly OwnedProcess[]): readonly OwnedProcess[] | undefined;
  /**
   * End processes and everything they started, around the runtime's own ending of their chat;
   * true only when the operating system says all of them are gone.
   */
  endProcesses(roots: readonly OwnedProcess[], endChat: () => Promise<unknown>): Promise<boolean>;
  /** The tool approvals a chat waits on now, from this computer's own record of it. */
  asksOf(chat: string): readonly PendingAsk[];
  /** The folder a chat works in, when known. */
  cwdOf(chat: string): string | undefined;
  /** The id a chat is kept under here. */
  chatKeyOf(sessionId: string): string;
}

/** What the link adds: the copies, the held runs, and the stop mark the turn reads last. */
export interface TurnTakerParts {
  rules: Pick<ComputerRules, 'validCopy' | 'decides' | 'versionHeld' | 'end'>;
  turns: HeldTurns;
  /** Keeps the prompt text a start carried, for its turn to read. */
  prompts: Pick<StartPrompts, 'took'>;
  askStop(runId: string): void;
}

/** A chat's processes and all they started, listed as the runtime was asked to stop; `undefined` when not known. */
interface StopView {
  processes: readonly OwnedProcess[] | undefined;
}

/** A chat this boot ran a turn in. */
interface KnownChat {
  runtimeType: string;
  cwd: string | undefined;
}

/** Whether a receipt says the turn was stopped. */
const ends = (receipt: InterruptReceipt | undefined): receipt is InterruptReceipt =>
  receipt?.outcome === 'acked' || receipt?.outcome === 'closed';

/** Settle with a promise, or with `undefined` after `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Serves the home's turn requests on an agent computer. */
export class TurnTaker {
  private readonly chats = new Map<string, KnownChat>();
  /** The stops of whole runs under way: one asked again meanwhile gets the same answer. */
  private readonly stops = new Map<string, Promise<InterruptReceipt>>();

  /**
   * Hold what it reads.
   *
   * @param deps - The face, the runtimes and the chats' own record.
   * @param parts - The copies and the held runs.
   */
  constructor(
    private readonly deps: TurnTakerDeps,
    private readonly parts: TurnTakerParts
  ) {}

  /** The turn features it serves. */
  features(): readonly string[] {
    return TURN_FEATURES;
  }

  /**
   * Answer one turn request.
   *
   * @param frame - The request.
   * @param emit - Send the answer back.
   */
  handle(frame: TurnRequestFrame, emit: (frame: RelayComputerFrame) => void): void {
    const { id, request } = frame;
    this.serve(request).then(
      (body) => emit({ type: 'result', id, ok: true, body }),
      (error: unknown) => {
        logger.warn('[SessionRelay] A turn request from the home failed', {
          op: request.op,
          error: error instanceof Error ? error.message : String(error),
        });
        emit({ type: 'error', id, ok: false, error: FAILED });
      }
    );
  }

  /** The runs held, the chats alive and the asks pending, for the status (§5.9). */
  status(): Pick<ComputerStatusRuns, 'held' | 'chats' | 'asks'> {
    this.parts.turns.saveOwed();
    const held = this.parts.turns.all().slice(0, AGENT_COMPUTER_MAX_TURNS);
    const asks = held.flatMap((run) =>
      this.pendingAsks(run).map((ask) => ({ runId: run.runId, askId: ask.id }))
    );
    return {
      held: held.map(({ runId }) => ({
        runId,
        rulesVersion: this.parts.rules.versionHeld(runId),
      })),
      chats: this.liveChats(held).slice(0, AGENT_COMPUTER_MAX_TURNS),
      asks: asks.slice(0, AGENT_COMPUTER_MAX_TURNS),
    };
  }

  private async serve(request: TurnRequestFrame['request']): Promise<unknown> {
    switch (request.op) {
      case 'turn.start':
        return this.start(request);
      case 'turn.stop':
        return this.stop(request);
      case 'turn.answer':
        return { ok: await this.answer(request) };
      case 'sessions.end':
        return { ended: await this.endChats(request) };
    }
  }

  /** Take a run, or refuse it. Nothing is awaited before the run is held. */
  private async start(start: TurnStartRun): Promise<TurnStartAnswer> {
    const { run } = start;
    const { turns, rules } = this.parts;
    const { runId } = run;
    const refusal = this.deps.refusal();
    if (refusal) throw new Error(refusal);
    if (turns.tookThisBoot(runId)) return { refused: 'already_held' };
    const copy = rules.decides(runId) ? rules.validCopy(runId)?.copy : undefined;
    if (!copy || copy.agentId !== run.agentId || copy.sessionId !== run.sessionId)
      return { refused: 'rules_missing' };
    // The agent's runner lease was checked before this (`dialer/relay-served.ts`), and a copy
    // decides nothing without it.
    // A stage never opens a turn of its own, so it would end no run and join another's rules.
    if (run.chatBox?.disposition === 'stage') throw new Error('A stage is not a run of its own');
    if (turns.goingOnIn(run.sessionId) || turns.full()) return { refused: 'chat_busy' };
    const face = this.deps.face();
    if (!face) throw new Error('This computer’s face is not built yet');
    turns.take(run);
    this.parts.prompts.took(start);
    // A task's frame comes as a block, left out of the request's own append.
    const append = [run.systemPromptAppend, start.blocks.taskAppend].filter(Boolean).join('\n\n');
    const permissionCeiling = strictestOf(run.permissionCeiling, copy.rules.level);
    try {
      const answer = await face.start({
        ...run,
        ...(append ? { systemPromptAppend: append } : {}),
        ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
        ...(run.unattended || copy.rules.unattended ? { unattended: true } : {}),
      });
      if ('refused' in answer) turns.letGo(runId);
      return answer;
    } catch (error) {
      turns.letGo(runId);
      throw error;
    }
  }

  /**
   * Stop a run whose rules changed or ended here, as the home's stop does.
   *
   * @param runId - The run.
   * @returns Whether its turn is known to be over.
   */
  async stopRun(runId: string): Promise<boolean> {
    return (await this.stop({ op: 'turn.stop', runId })).outcome !== 'unconfirmed';
  }

  /** Stop one run, or one item of it. */
  private stop(request: TurnStopRequest): Promise<InterruptReceipt> {
    const { runId, backgroundWorkId } = request;
    if (backgroundWorkId !== undefined) return this.stopNow(request);
    const going = this.stops.get(runId);
    if (going) return going;
    const stop = this.stopNow(request).finally(() => this.stops.delete(runId));
    this.stops.set(runId, stop);
    return stop;
  }

  /** The stop itself (O9). */
  private async stopNow(request: TurnStopRequest): Promise<InterruptReceipt> {
    const { turns } = this.parts;
    const { runId, backgroundWorkId } = request;
    const run = turns.get(runId);
    const notRunning: InterruptReceipt = {
      outcome: 'not-running',
      reason: 'no-open-turn',
      runtime: run?.runtime ?? 'unknown',
    };
    const face = this.deps.face();
    if (!face) return notRunning;
    // One item only: the run's turn and its processes are left alone.
    if (backgroundWorkId !== undefined)
      return (await face.stop(runId, backgroundWorkId)) ?? notRunning;
    if (!run || run.state === 'ended') return notRunning;
    // Read last before the runtime is called: a turn still starting then never runs.
    this.parts.askStop(runId);
    if (run.state === 'starting' && face.withdraw(runId)) {
      turns.letGo(runId);
      return notRunning;
    }
    const before: StopView = { processes: [] };
    const receipt = await within(this.stopTurn(face, run, before), STOP_WAIT_MS);
    // The runtime's word that it closed the chat is checked: a shell may outlive its process.
    if (receipt?.outcome === 'closed') {
      // Its turn may end while that is checked: stopped, and not yet known to be closed.
      run.stopped = { outcome: 'unconfirmed', runtime: receipt.runtime };
      return this.endProcesses(run, receipt, before);
    }
    if (ends(receipt)) {
      run.stopped = receipt;
      return receipt;
    }
    // It ended, or was let go unstarted, while the stop waited: there is nothing to end.
    if (!turns.holds(runId)) return notRunning;
    return this.endProcesses(run, receipt, before);
  }

  /** The runtime's receipt, once it says the turn stopped; a run still launching is waited for. */
  private async stopTurn(
    face: TakerFace,
    run: HeldTurn,
    before: StopView
  ): Promise<InterruptReceipt | undefined> {
    const { turns } = this.parts;
    if (run.state === 'starting') {
      await new Promise<void>((resolve) => {
        const off = turns.onChange(() => {
          if (run.state === 'starting' && turns.get(run.runId) === run) return;
          off();
          resolve();
        });
      });
    }
    if (!turns.holds(run.runId)) return undefined;
    // Listed while the parent lives: once it is gone, nothing ties a shell to this chat.
    const own = this.processesOf(run);
    before.processes = own && this.deps.listProcesses(own);
    // A stop that throws confirms nothing: the processes are ended.
    const receipt = await face.stop(run.runId).catch(() => undefined);
    if (receipt === undefined || ends(receipt)) return receipt;
    // Not confirmed: the turn has what is left of the wait to end on its own.
    await new Promise<void>((resolve) => {
      const off = turns.onChange(() => {
        if (turns.holds(run.runId)) return;
        off();
        resolve();
      });
      if (!turns.holds(run.runId)) {
        off();
        resolve();
      }
    });
    return receipt;
  }

  /**
   * End the chat's processes, and say `closed` only once none is left. The run's rules go first and
   * for good, so nothing it asks for is allowed meanwhile, and a copy the home renews before it
   * hears of this is refused too. Unconfirmed, it stays held.
   */
  private async endProcesses(
    run: HeldTurn,
    receipt: InterruptReceipt | undefined,
    before: StopView
  ): Promise<InterruptReceipt> {
    const { rules, turns } = this.parts;
    const runtime = receipt?.runtime ?? run.runtime ?? 'unknown';
    rules.end(run.runId);
    turns.changed();
    if (!(await within(this.endAndCheck(run, before), END_WAIT_MS))) {
      logger.error('[SessionRelay] A stopped run’s processes could not be ended', {
        runId: run.runId,
        runtime,
      });
      run.unconfirmed = true;
      return { outcome: 'unconfirmed', runtime };
    }
    const closed: InterruptReceipt =
      receipt?.outcome === 'closed'
        ? receipt
        : { outcome: 'closed', reason: 'ack-timeout', runtime };
    turns.endStopped(run.runId, closed);
    return closed;
  }

  /**
   * End a run's chat, and whether it is known to be over. A runtime that gives chats their own
   * processes is checked against the operating system; one whose process serves others is never
   * ended for one chat, and has to say itself that the chat ended. A chat with nothing running (its
   * process died) is over.
   */
  private async endAndCheck(run: HeldTurn, { processes }: StopView): Promise<boolean> {
    const { chat } = run;
    const runtimes = this.deps.runtimes();
    const now = this.processesOf(run);
    const known = processes !== undefined && now !== undefined;
    const roots = [...(processes ?? []), ...(now ?? [])];
    const mustSay = this.inUse(run).some((one) => !one.processesOf && this.isUp(one, chat));
    let said = false;
    const endChat = async () => void (said = (await this.endSessions([chat])).has(chat));
    const gone = await this.deps.endProcesses(roots, endChat);
    const stillUp = runtimes.some((one) => this.isUp(one, chat) || one.processesOf?.(chat)?.length);
    return known && gone && (said || !mustSay) && !stillUp;
  }

  /** The runtimes that may run a run's chat. */
  private inUse({ chat, runtime: type }: HeldTurn): readonly TakerRuntime[] {
    return this.deps.runtimes().filter((one) => one.type === type || this.isUp(one, chat));
  }

  /** The chat's own processes, or `undefined` when a runtime cannot name one that may run. */
  private processesOf(run: HeldTurn): readonly OwnedProcess[] | undefined {
    const own = this.inUse(run).map((one) => (one.processesOf ? one.processesOf(run.chat) : []));
    return own.some((some) => some === undefined) ? undefined : own.flatMap((some) => some ?? []);
  }

  /** Apply a person's answer to one ask, once; `false` when anything does not match. */
  private async answer(request: TurnAnswerRequest): Promise<boolean> {
    const { runId, askId, inputDigest, response } = request;
    const run = this.parts.turns.get(runId);
    if (!run || run.state !== 'live' || !this.parts.rules.decides(runId)) return false;
    const ask = this.pendingAsks(run).find((one) => one.id === askId);
    if (!ask || hashApprovalInput(ask.input) !== inputDigest) return false;
    const face = this.deps.face();
    if (!face?.answer) return false;
    // Spent before anything is awaited, so the same answer sent again applies nothing.
    run.spentAsks.add(askId);
    try {
      return (await face.answer(runId, askId, response)) === true;
    } catch (error) {
      // An ask still open was not answered: the home keeps the answer and sends it again.
      run.spentAsks.delete(askId);
      throw error;
    }
  }

  /** End the asked chats; only those a runtime ended are named. */
  private async endChats({ sessionIds }: SessionsEndRequest): Promise<string[]> {
    const ended = await this.endSessions(sessionIds);
    return sessionIds.filter((id) => ended.has(id));
  }

  /** End chats at every runtime, whichever id each holds them under; the asked ids that ended. */
  private async endSessions(ids: readonly string[]): Promise<Set<string>> {
    const ended = new Set<string>();
    await Promise.all(
      this.deps.runtimes().map(async (runtime) => {
        const asked = new Map<string, string>();
        for (const id of ids) {
          const key = this.deps.chatKeyOf(id);
          for (const alias of [
            id,
            key,
            runtime.getInternalSessionId(id),
            runtime.getInternalSessionId(key),
          ])
            if (alias) asked.set(alias, id);
        }
        try {
          const done = await runtime.endSessionsWhere(({ sessionId }) => asked.has(sessionId));
          for (const id of done) if (asked.has(id)) ended.add(asked.get(id)!);
        } catch (error) {
          logger.warn('[SessionRelay] A runtime could not end its chats', {
            runtime: runtime.type,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })
    );
    return ended;
  }

  /** The asks a held run's own live turn waits on, less those already answered. */
  private pendingAsks(run: HeldTurn): readonly PendingAsk[] {
    if (run.state !== 'live') return [];
    return this.deps
      .asksOf(run.chat)
      .filter(
        (ask) => !run.spentAsks.has(ask.id) && RelayRequestIdSchema.safeParse(ask.id).success
      );
  }

  /** The chats of the held runs, and those of this boot whose process is still up. */
  private liveChats(held: readonly HeldTurn[]): ComputerStatusRuns['chats'] {
    for (const run of held) {
      if (run.runtime === undefined) continue;
      this.chats.delete(run.chat);
      this.chats.set(run.chat, {
        runtimeType: run.runtime,
        cwd: this.deps.cwdOf(run.chat) ?? run.cwd ?? this.chats.get(run.chat)?.cwd,
      });
    }
    const goingOn = new Set(held.filter((run) => run.state !== 'ended').map((run) => run.chat));
    const live: ComputerStatusRuns['chats'] = [];
    // Newest first, so a list at its cap keeps the chats at work.
    for (const [chat, known] of [...this.chats].reverse()) {
      if (!goingOn.has(chat) && !this.stillUp(chat, known.runtimeType)) {
        this.chats.delete(chat);
        continue;
      }
      const entry = { sessionId: chat, runtimeType: known.runtimeType, cwd: known.cwd };
      if (
        RelaySessionIdSchema.safeParse(entry.sessionId).success &&
        RuntimeTypeSchema.safeParse(entry.runtimeType).success &&
        ComputerPathSchema.safeParse(entry.cwd).success
      )
        live.push(entry as ComputerStatusRuns['chats'][number]);
    }
    return live;
  }

  /** Whether a chat's runtime still has a process or background work for it. */
  private stillUp(chat: string, runtimeType: string): boolean {
    const runtime = this.deps.runtimes().find((one) => one.type === runtimeType);
    return runtime !== undefined && this.isUp(runtime, chat);
  }

  /** Whether a runtime has a process, an open turn or background work for a chat. */
  private isUp(runtime: TakerRuntime, chat: string): boolean {
    const warmth = runtime.getSessionWarmth?.(chat);
    if (warmth === 'warming' || warmth === 'warm' || warmth === 'running') return true;
    return runtime.isTurnOpen?.(chat) === true || runtime.holdsBackgroundWork?.(chat) === true;
  }
}
