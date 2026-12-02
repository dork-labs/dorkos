/**
 * The space face of the turn port (spec `turns-survive-restarts` §3.1,
 * DOR-5157): the one door a space-side caller starts and watches a turn
 * through.
 *
 * `start()` answers at acceptance, never at turn start: it saves the run
 * (`queued`, transition 1, with the reason it waits when admission would hold
 * it now) and its `start_turn` effect in one transaction and returns. The outbox's worker then hands the run over: the `start_turn`
 * handler asks admission (`admission.ts`), and only then the computer face
 * (`services/session/turn-port`), which is the only turn code this domain
 * imports (§3.4). Waiting is decided here, on the space side; the computer
 * face only accepts or refuses.
 *
 * **Where the words are.** The run record holds no words (§4.1). Until the
 * turn starts they are where the caller keeps them: in its own store, named
 * by `sourceRef` and read back through the {@link WordSource} its kind's owner
 * registered; or a composer's words with no row yet in the run's own start
 * (`composer-words.ts`, §3.7); a restart in between loses neither. Any other
 * caller's are in this process only: a restart cancels the run `start_lost`
 * (§4.7) and its asker hears it. This process's copy goes once the run ends.
 *
 * **Refusals at the door.** A start the space face can judge itself is
 * refused before anything is saved, with the plain sentence the caller shows:
 * words past the cap, a malformed request, an agent no registered agent
 * answers to (§3.1).
 *
 * **Watching.** {@link SpaceTurnPort.watch} hears every committed status
 * change of a run, as the run now reads, after the transaction that made it
 * (§3.1 `watch`). Every device reads the durable half, `run_update` on the
 * chat's stream (`run-view.ts`); this is the in-process half a space-side
 * caller needs today.
 *
 * {@link SpaceTurnPort.watchEvents} hears what the run's turn says, event by
 * event, for a caller that reads it (a scheduled task's summary, T12).
 *
 * `stop` came with its first caller, the scheduler (T12); `answer` arrives
 * with its own.
 *
 * @module services/runs/turn-port
 */
import { followLateRuns, lateRunsMark, type FollowLateRunsOptions } from './late-runs.js';
import {
  RunIdSchema,
  StartTurnInputSchema,
  wordsWaitInComposer,
  type RoomTurn,
  type StartTurnInput,
  type StartTurnResult,
  type WaitReason,
} from '@dorkos/shared/turn-port';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from '@dorkos/shared/session-relay';
import {
  NO_ACCOUNT_LEDGER,
  type AccountLeaveReason,
  type NamedAccount,
} from '@dorkos/shared/turn-account';
import type { InterruptReceipt, StreamEvent } from '@dorkos/shared/schemas';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { logger } from '../../lib/logger.js';
import {
  chatKeyOf,
  type ComputerTurnPort,
  type HandOverResult,
} from '../session/turn-port/index.js';
import type { StartTurns } from './effects/start-turns.js';
import type { EffectStore } from './effects/effect-store.js';
import { letGoOfWakeWords, WAKE_SOURCE } from './effects/wakes.js';
import { StartPayloadSchema, startPayloadOf, type StartPayload } from './effects/start-payload.js';
import { composerWordsOf, savedStartOf } from './effects/composer-words.js';
import { isUndecided, type RunStore, type TurnRun } from './run-store.js';
import type { RequeueCause } from './run-types.js';
import type { AccountRuleSettings } from './admission.js';
import {
  previewAccountOf,
  type AccountPreview,
  type AccountPreviewProbe,
} from './account-preview.js';
import { writeStopReceipt, writeStopRequest } from './run-stops.js';
import { RUN_ENDS, runTurnEvents, stopRun, type RunTurnReading } from './run-turn-stream.js';

export { RUN_ENDS };

/** Why the space face refused a start before saving anything. */
export type SpaceRefusalReason =
  'content_too_long' | 'invalid_input' | 'invalid_agent_path' | 'agent_paused';

/** A start refused at `start()`: nothing was saved. */
export class TurnStartRefusedError extends Error {
  /**
   * Refuse a start.
   *
   * @param reason - Which check refused it.
   * @param message - The plain sentence a caller shows.
   */
  constructor(
    readonly reason: SpaceRefusalReason,
    message: string
  ) {
    super(message);
    this.name = 'TurnStartRefusedError';
  }
}

/** Reads a run's words back from the store its caller keeps them in. */
export interface WordSource {
  /**
   * The words, or `undefined` when the source no longer holds them.
   *
   * @param id - The source's own id: what follows `<kind>:` in the run's `sourceRef`.
   * @param run - The run, by the chat it is kept under now (a rebind moves a
   *   chat's rows to the id the runtime settled on, and its runs with them).
   */
  read(id: string, run: Pick<TurnRun, 'sessionId'>): string | undefined;
  /**
   * The app that asked, when the source is a mini app's: named in the owner's
   * notice when a start it was answered never runs (§3.1).
   *
   * @param id - The source's own id.
   * @param run - The run, by the chat it is kept under now.
   */
  app?(
    id: string,
    run: Pick<TurnRun, 'sessionId'>
  ): { extensionId: string; name: string } | undefined;
  /**
   * Let the words go for good: the run will never read them, though no move
   * of its says so (recovery decided a turn a restart ended, §7.3, step 4).
   *
   * @param id - The source's own id.
   * @param run - The run, by the chat it is kept under now.
   */
  forget?(id: string, run: Pick<TurnRun, 'sessionId'>): void;
  /**
   * The run ended with nobody in this process reading it for its caller: a
   * restart cut its turn, or lost its start (§7.3, steps 4 and 5). The
   * source ends its caller's own record with the run's ending, which is how
   * whoever asked is told, once. Called inside the transaction that retires,
   * decides or cancels the run; once per run.
   *
   * @param id - The source's own id.
   * @param run - The run, `ended` or `cancelled`.
   * @param told - False past the age bound (§7.3): the ending is recorded and nothing wakes.
   */
  ended?(id: string, run: TurnRun, told: boolean): void;
  /**
   * Build the turn now, for a source whose run holds no words (a room trigger,
   * T10b, §3.10): called by `start_turn` after admission's `go`, with the run's
   * slot held. It answers the whole start, words and room block, or `nothing`
   * when nothing is left to answer (it has written its own line, and the run is
   * cancelled with `why`). A throw frees the slot and is retried.
   *
   * @param id - The source's own id, from `source_ref`.
   * @param run - The run.
   * @param start - Its saved start.
   */
  build?(id: string, run: TurnRun, start: StartPayload): Promise<BuiltTurn>;
  /**
   * What became of a built turn: the computer face's answer, or `undefined`
   * when it was not handed over after all (it is back in line, or a halt took
   * it back). Always called once for each `build` that answered a turn.
   *
   * @param id - The source's own id.
   * @param run - The run.
   * @param result - The computer face's answer.
   */
  handed?(id: string, run: TurnRun, result: HandOverResult | undefined): void;
  /**
   * The run recorded `started`, or ended after it: the source may mark what
   * the turn has read (a room's read cursor). Called after the run's own write,
   * and again when it ends, so it must be safe to repeat.
   *
   * @param id - The source's own id.
   * @param run - The run, as moved.
   */
  started?(id: string, run: TurnRun): void;
  /**
   * Where a continuation of a run a restart cut keeps its words (T10b-2): its
   * own `source_ref`, so the source builds the continuation's turn as it built
   * the first. Absent, the continuation reads DorkOS's own words (`restart:`).
   *
   * @param id - The source's own id, from the dead run's `source_ref`.
   * @param dead - The run a restart cut.
   */
  continuationRef?(id: string, dead: TurnRun): string;
  /**
   * The run was cancelled before any turn of its own (a refusal at the door,
   * a throw, a `withdraw`, a lost start): a source that marked the run as sent
   * when it was saved rolls that mark back here (§3.9, an account's resume).
   * Called inside the transaction that cancels the run, for every `cancelled`
   * run that names the source; {@link ended} is unchanged.
   *
   * @param id - The source's own id.
   * @param run - The run, `cancelled`.
   */
  endedWithoutTurn?(id: string, run: TurnRun): void;
  /**
   * The source is a protected source's (T11b, §4.7): its runs' words are
   * claimed when the run is let go, and a claim is given back only on the
   * computer's own word that the runtime was not given them. A flag the source
   * declares; the record never reads it from `source_ref`.
   */
  readonly protected?: true;
  /**
   * Whether a `queued` protected run's claim is made (its receipt left
   * `accepted`): such a run is never built again (§4.7).
   *
   * @param id - The source's own id.
   * @param run - The run, `queued`.
   */
  claimed?(id: string, run: TurnRun): boolean;
  /**
   * Give a protected run's claim back: the computer answered that the runtime
   * was not given the words, and the reason is a wait. Called inside the
   * transaction that records the wait or the move back in line.
   *
   * @param id - The source's own id.
   * @param run - The run.
   */
  giveBack?(id: string, run: TurnRun): void;
  /**
   * A protected run went back in line from `starting` (8), or was handed back
   * while still `queued`, with its cause (T11b). Called inside the move's
   * transaction. Only a cause on {@link REQUEUE_CAUSES} gives the claim back.
   *
   * @param id - The source's own id.
   * @param run - The run, `queued`.
   * @param cause - Why, when the writer said.
   */
  backInLine?(id: string, run: TurnRun, cause: RequeueCause | undefined): void;
  /**
   * A protected run ended after `started`: the source settles its record with
   * the run's ending, inside the transaction that writes the ending (T11b).
   *
   * @param id - The source's own id.
   * @param run - The run, `ended`.
   */
  endedAfterStart?(id: string, run: TurnRun): void;
  /**
   * Admission let the run go on another account than its own, because its
   * own was out or signed out (DOR-5190): the source records the move where
   * its person reads the run (a task's run row). Called once, before the
   * hand-over.
   *
   * @param id - The source's own id.
   * @param run - The run.
   * @param move - Which account it would have used, the one it runs on, and why.
   */
  accountMoved?(id: string, run: TurnRun, move: AccountMove): void;
}

export type { AccountPreview } from './account-preview.js';

/** A run admission moved to another account (DOR-5190). */
export interface AccountMove {
  from: NamedAccount;
  to: NamedAccount;
  why: AccountLeaveReason;
  /** The chat the run left when its work went on in a new one (admission's `continue`). */
  fromChat?: string;
}

/**
 * What a source that builds its turn at hand-over answers (T10b). `within` runs
 * the hand-over in the async context the source built the turn in (a room's
 * dispatch scope), so the turn it launches carries that context as it did when
 * the room handed it over itself. `busy` puts the run back in line: what it
 * waits on is still the source's (a room's last turn is still being wound up).
 */
export type BuiltTurn =
  | { kind: 'turn'; input: StartTurnInput; within?: <T>(fn: () => T) => T }
  | { kind: 'nothing'; why: string }
  /**
   * Not now. A protected source names when to try again and why (`retryAt`,
   * `wait`, T11b): the run waits that long, and the wait does not count
   * toward the worker's attempts. A room's `busy` names neither.
   */
  | { kind: 'busy'; retryAt?: number; wait?: WaitReason };

/** Which runs a watcher hears. */
export type RunWatchFilter = { runId: string } | { sessionId: string } | undefined;

/** What {@link SpaceTurnPort} needs. */
export interface SpaceTurnPortDeps {
  runs: RunStore;
  /** The run record's clock, epoch ms; the account preview reads it. Absent reads `Date.now`. */
  now?: () => number;
  effects: EffectStore;
  /** The person's settings the account rule reads (DOR-5190); absent reads as the defaults. */
  accountSettings?: () => AccountRuleSettings;
  /**
   * The folder a registered agent lives in, by Mesh id, or `undefined` when
   * no agent answers to it. Absent (no Mesh yet), the computer face judges.
   */
  agentHome?: () => ((agentId: string) => string | undefined) | undefined;
  /**
   * Admission's answer for a run just saved, so it shows why it waits from
   * its first moment (§4.6) and its caller can say so. The `start_turn`
   * handler asks again before every hand-over; this decides nothing.
   */
  preview?: (run: TurnRun, start: StartPayload) => WaitReason | undefined;
  /**
   * The paused agent a start is for, when it is paused (admission's own
   * source): a mini app's send or start is refused then, as it always has
   * been, because nobody can yet see a waiting run to take it back (§3.5).
   */
  pausedAgent?: (
    agentId: string | null,
    cwd: string | undefined,
    sessionId: string
  ) => { name: string } | undefined;
  /** Whether a queue row still holds a run's words (this computer's queue). */
  queueRowExists?: (queueMessageId: string) => boolean;
  /** The computer face, for taking back a run its caller no longer wants. */
  computer?: () => ComputerTurnPort | undefined;
  /** The record side of the hand-overs, for cancelling a run that never left here. */
  starts?: () => StartTurns | undefined;
  /** Every event of a run's turn from now on (`watchRunEvents` on this computer). */
  events?: (runId: string, hear: (event: StreamEvent) => void) => () => void;
  /**
   * A room turn's chat events from its own `turn_start` on (`watchRunSessionEvents`
   * on this computer): what a room reads its turn by (T10).
   */
  sessionEvents?: RunSessionEventsWatch;
  /** Whether a room turn's run is parked on a person (`runTurnWaitsOnPerson` on this computer). */
  waitsOnPerson?: (runId: string) => boolean;
  /**
   * Take the seed a person's move to another runtime saved for this chat's
   * first message (ADR `261130-135004`), and the runtime it was saved for.
   * Called inside the transaction that saves a person's message, so the seed
   * moves into that run's saved start exactly once; the caller's own store
   * keeps it until then. Absent, nothing is taken.
   */
  takeSeed?: (
    sessionId: string,
    runId: string
  ) => { seedContext: string; runtime: string } | undefined;
  /**
   * Put back a seed {@link takeSeed} moved into a run that was cancelled
   * before its turn, so the next first message carries it. Only the run that
   * took it can (the hook checks the run id). Called inside the transaction
   * that cancels the run.
   */
  returnSeed?: (sessionId: string, runId: string, seedContext: string) => void;
}

/** How a room reads its turn: the chat's events of that run's turn, then its end. */
export type RunSessionEventsWatch = (
  runId: string,
  hear: (event: SessionEvent) => void,
  ended: (err?: Error) => void
) => () => void;

/** The space face. See the module documentation. */
export class SpaceTurnPort {
  /** Words held for runs with no source, by run id, until they start or end. */
  private readonly words = new Map<string, string>();
  /** A room turn's context, by run id, kept like its words (`RoomTurnSchema`). */
  private readonly roomContexts = new Map<string, RoomTurn['context']>();
  private readonly sources = new Map<string, WordSource>();
  private readonly watchers = new Set<{ filter: RunWatchFilter; hear: (run: TurnRun) => void }>();

  /**
   * Build the space face over the run record and its outbox.
   *
   * @param deps - The stores, and Mesh's answer for an agent.
   */
  constructor(private readonly deps: SpaceTurnPortDeps) {}

  /**
   * Start a turn: save the run and its `start_turn` and answer at once.
   *
   * @param input - A {@link StartTurnInput}; parsed here, so a caller cannot pass more.
   * @param opts.runId - The run's id, when the caller minted it (a ULID): a caller
   *   that keeps the words in its own row names the run by that row's id, so the
   *   row, the run, the queue row its words become and the caller's receipt share
   *   one id. Not part of the port's payload; the space side mints every run id.
   * @param opts.handOverAt - Epoch ms before which the worker leaves its hand-over
   *   alone: a caller handing the run over now (`hand-over-now.ts`) goes first.
   * @returns The run's id, its status (`queued`) and its place among the chat's waiting runs.
   *   A start under a `startKey` that already made a run saves nothing and answers that run.
   * @throws {TurnStartRefusedError} When the start is refused before anything is saved.
   */
  start(
    input: StartTurnInput,
    opts: { runId?: string; handOverAt?: number } = {}
  ): StartTurnResult {
    // Only the server's own save marks a start protected, and only its claim carries a
    // page's events (T11b): never a caller.
    const serverOnly = (['protectedWords', 'docEvents'] as const).find(
      (field) => input?.[field] !== undefined
    );
    if (serverOnly) {
      throw new TurnStartRefusedError(
        'invalid_input',
        `The turn could not be started: ${serverOnly} is set only by DorkOS.`
      );
    }
    return this.save(input, opts);
  }

  /**
   * Save a protected source's run and its `start_turn` (T11b, §4.7), inside
   * the caller's transaction (the acceptance service's, so the source, its
   * receipt, its run and its start are one write). The run holds no words: its
   * source builds them at hand-over and claims them there.
   *
   * @param input - The start, `protectedWords: true`, with a `sourceRef`.
   * @returns The run's id and status.
   */
  startProtected(input: StartTurnInput): StartTurnResult {
    if (input.protectedWords !== true || input.sourceRef === undefined) {
      throw new Error('A protected start names its source and is marked protected');
    }
    return this.save(input, {});
  }

  private save(
    input: StartTurnInput,
    opts: { runId?: string; handOverAt?: number }
  ): StartTurnResult {
    const parsed = StartTurnInputSchema.safeParse(input);
    if (!parsed.success) {
      const tooLong =
        typeof input?.content === 'string' &&
        input.content.length > SESSION_RELAY_MAX_MESSAGE_LENGTH;
      throw tooLong
        ? new TurnStartRefusedError(
            'content_too_long',
            `Keep the message under ${SESSION_RELAY_MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters.`
          )
        : new TurnStartRefusedError(
            'invalid_input',
            `The turn could not be started: ${parsed.error.issues[0]?.message ?? 'bad input'}.`
          );
    }
    const start = parsed.data;
    if (opts.runId !== undefined && !RunIdSchema.safeParse(opts.runId).success) {
      throw new TurnStartRefusedError(
        'invalid_input',
        'The turn could not be started: bad run id.'
      );
    }
    if ((start.endIfBusy || start.room) && start.origin.kind !== 'room') {
      throw new TurnStartRefusedError(
        'invalid_input',
        'The turn could not be started: only a room’s turn ends when its chat is busy.'
      );
    }
    const home = this.deps.agentHome?.();
    if (start.agentId !== undefined && home && home(start.agentId) === undefined) {
      throw new TurnStartRefusedError(
        'invalid_agent_path',
        'Choose a registered agent before starting this chat'
      );
    }
    const app =
      start.origin.kind === 'extension-message' || start.origin.kind === 'extension-start';
    // A send to a chat by id names no agent or folder: its chat's agent answers.
    // A protected source's start is saved and waits `paused` (§4.7).
    const paused =
      app && !start.protectedWords
        ? this.deps.pausedAgent?.(start.agentId ?? null, start.cwd, start.sessionId)
        : undefined;
    if (paused) {
      // Today's words and today's rule: nothing is queued, nothing kept for later.
      throw new TurnStartRefusedError('agent_paused', `${paused.name} is paused.`);
    }
    const { runs, effects } = this.deps;
    const [run, again] = runs.transaction((): [TurnRun, boolean] => {
      // One key, one run (§6.4): a source asking again is answered, never doubled.
      const made = start.startKey !== undefined ? runs.findByStartKey(start.startKey) : undefined;
      if (made) return [made, true];
      let created = runs.create({
        ...(opts.runId !== undefined ? { id: opts.runId } : {}),
        chatKey: start.sessionId,
        status: 'queued',
        openedBy: 'caller',
        origin: start.origin,
        ...(start.agentId !== undefined ? { agentId: start.agentId } : {}),
        ...(start.sourceRef !== undefined ? { sourceRef: start.sourceRef } : {}),
        ...(start.notAfter !== undefined ? { notAfter: start.notAfter } : {}),
        ...(start.startKey !== undefined ? { startKey: start.startKey } : {}),
        ...(start.askedByRef !== undefined ? { askedByRef: start.askedByRef } : {}),
      });
      const saved = this.withSavedSeed(start, created.id);
      const waits = this.deps.preview?.(created, startPayloadOf(saved));
      if (waits !== undefined) created = runs.move(created, 'queued', { waitReason: waits });
      effects.insert({
        kind: 'start_turn',
        key: `start:${created.id}:${created.attempt}`,
        runId: created.id,
        // The chat it orders behind: only a run whose words stay at their
        // source waits in line here; a composer's words wait as a queue row.
        ...(wordsWaitInComposer(start) ? {} : { sessionId: created.sessionId }),
        payload: savedStartOf(saved),
        delivery: 'repeatable',
        notAfter: start.notAfter ?? null,
        ...(opts.handOverAt !== undefined ? { availableAt: opts.handOverAt } : {}),
      });
      return [created, false];
    });
    if (!again && !start.protectedWords) this.words.set(run.id, start.content);
    if (start.room) this.roomContexts.set(run.id, start.room.context);
    return { runId: run.id, status: run.status, queuePosition: this.queuePositionOf(run) };
  }

  /**
   * A person's message with the seed a move saved for the chat, when one
   * waits; any other start as it came. Inside `start()`'s transaction only.
   * The move's runtime binds the chat, whatever the window asked for.
   */
  private withSavedSeed(start: StartTurnInput, runId: string): StartTurnInput {
    if (start.origin.kind !== 'interactive' || start.seedContext !== undefined) return start;
    const taken = this.deps.takeSeed?.(start.sessionId, runId);
    return taken ? { ...start, seedContext: taken.seedContext, runtime: taken.runtime } : start;
  }

  /**
   * Take the seed an automatic move saved for a new chat, for the agent's run
   * that moves into it (DOR-5190). Inside the move's transaction only.
   *
   * @param sessionId - The new chat.
   * @param runId - The run that moves there.
   */
  takeMovedSeed(sessionId: string, runId: string): { seedContext: string } | undefined {
    return this.deps.takeSeed?.(sessionId, runId);
  }

  /**
   * A person's message was cancelled before its turn (refused at the door,
   * withdrawn, lost): a seed it took goes back where
   * {@link SpaceTurnPortDeps.takeSeed} took it from, and only if this run took
   * it. Inside the cancelling transaction, before the run's start loses its seed.
   *
   * @param run - The run, `cancelled`.
   */
  cancelledBeforeTurn(run: TurnRun): void {
    if (run.origin?.kind !== 'interactive' || !this.deps.returnSeed) return;
    const seed = (this.deps.effects.openStartOf(run.id)?.payload as { seedContext?: unknown })
      ?.seedContext;
    if (typeof seed === 'string') this.deps.returnSeed(run.sessionId, run.id, seed);
  }

  /**
   * A registered agent's home, by its Mesh id: how a caller that knows an
   * agent by its folder checks that an id it read there names that folder.
   *
   * @param agentId - The agent's Mesh id.
   * @returns The home, or `undefined` when Mesh is not running or knows no such agent.
   */
  agentHomeOf(agentId: string): string | undefined {
    return this.deps.agentHome?.()?.(agentId);
  }

  /**
   * One run by id (§3.1 `get`).
   *
   * @param runId - The run.
   */
  get(runId: string): TurnRun | undefined {
    return this.deps.runs.get(runId);
  }

  /**
   * A chat's runs, oldest first (§3.1 `list`).
   *
   * @param sessionId - The chat, by any id it answers to.
   */
  list(sessionId: string): TurnRun[] {
    return this.deps.runs.listForChat(sessionId);
  }

  /**
   * Every live run, in every chat, oldest first (§3.4.1, T17b): each carries
   * its chat, agent, status and `waitingOnPerson`. For a reader that counts
   * across chats; one chat's runs are {@link list}.
   */
  liveRuns(): TurnRun[] {
    return this.deps.runs.liveRuns();
  }

  /**
   * Take back a run that has not started, because its caller is gone (a mini
   * app stopped or was removed): its queue row leaves the chat's queue, or a
   * run with no row is cancelled, even while its hand-over is under way (the
   * row that hand-over writes is not kept, and its launch finds the run gone).
   * A run whose launch has begun is left to end as it ends.
   *
   * @param runId - The run.
   * @param why - Kept on the run when it is cancelled here.
   * @returns Whether it was taken back: false when it had already begun, or ended.
   */
  withdraw(runId: string, why: string): boolean {
    const run = this.deps.runs.get(runId);
    if (run?.status !== 'queued') return false;
    const computer = this.deps.computer?.();
    if (run.queueMessageId !== null) {
      // The computer face is always wired at boot; without it nothing removes the row.
      computer?.removeQueued(run.sessionId, run.queueMessageId);
      return this.deps.runs.get(runId)?.status === 'cancelled';
    }
    // A plan waiting in the dispatcher is dropped; one still being handed
    // over meets the cancelled run.
    computer?.withdraw(run.id);
    this.deps.starts?.()?.cancel(run.id, why);
    return this.deps.runs.get(runId)?.status === 'cancelled';
  }

  /**
   * Stop one run (§3.1 `stop`), leaving its chat's queue and other runs alone.
   * A run that has not begun is taken back and cancelled (`stopped`). A run
   * whose turn is running has the request written on it before its computer
   * is asked, and the receipt after, so a crash in between still shows it was
   * asked (§4.4). A launch under way has no turn to stop yet: the request is
   * written on it (DOR-5566), so a run put back in line from `starting` is never
   * built again, but the computer is not asked, and the caller asks again once
   * the run has `started`.
   *
   * @param runId - The run.
   * @param by - Who asked, as a `dork:` reference, when known.
   * @returns The receipt, or `undefined` when no turn was asked to stop.
   */
  async stop(runId: string, by?: string): Promise<InterruptReceipt | undefined> {
    const run = this.deps.runs.get(runId);
    if (!run || RUN_ENDS.has(run.status)) return undefined;
    if (run.status === 'queued' && this.withdraw(runId, 'stopped')) return undefined;
    const request = writeStopRequest(this.deps.runs, run.sessionId, {
      via: 'stop',
      ...(by !== undefined ? { by } : {}),
    });
    const computer = this.deps.computer?.();
    if (request?.runId !== runId || !computer || run.status === 'starting') return undefined;
    const receipt = await computer.stop(runId);
    if (receipt) writeStopReceipt(this.deps.runs, request, receipt);
    return receipt;
  }

  /**
   * A run's turn, read back as the events its runtime sends, until it is over
   * (`run-turn-stream.ts`): for a caller that used to drive a runtime itself.
   *
   * @param runId - A run this caller started.
   * @param reading - How a run that never started is worded.
   */
  turnEvents(runId: string, reading: RunTurnReading): AsyncGenerator<StreamEvent> {
    return runTurnEvents(this, runId, reading);
  }

  /**
   * Stop a run's turn, asking again once a launch under way has started
   * (`run-turn-stream.ts`). Never rejects.
   *
   * @param runId - The run.
   * @param by - Who asked, as a `dork:` reference, when known.
   * @returns The receipt of the first ask, or `undefined` when no turn was running yet.
   */
  stopTurn(runId: string, by?: string): Promise<InterruptReceipt | undefined> {
    return stopRun(this, runId, by);
  }

  /**
   * Whether a chat's runtime still holds background work that may bring a later
   * turn, as the computer face answers it (§3.4.1, T17b part 2c). No computer
   * face, or a read that fails, answers no.
   *
   * @param chatId - The chat.
   */
  async holdsBackgroundWork(chatId: string): Promise<boolean> {
    return (
      (await this.deps
        .computer?.()
        ?.holdsBackgroundWork(chatId)
        .catch(() => false)) ?? false
    );
  }

  /**
   * Follow a chat's later turns the agent opens on its own (`late-runs.ts`,
   * §3.4.1, T17b part 2c), until it holds no more work, the window closes,
   * other work reaches the chat, or the caller stops.
   *
   * @param opts - What to follow, for how long, and who to tell.
   * @returns Stops following.
   */
  followLateRuns(opts: FollowLateRunsOptions): () => void {
    return followLateRuns(this, opts);
  }

  /**
   * A chat's mark for {@link followLateRuns}' `sinceMark`: the newest place
   * among the runs somebody other than the agent opened.
   *
   * @param chatId - The chat.
   */
  lateRunsMark(chatId: string): number {
    return lateRunsMark(this, chatId);
  }

  /**
   * Hear every event of a run's turn from now on: what its runtime says, as
   * the chat's stream shows it. Nothing before the call is replayed.
   *
   * @param runId - The run.
   * @param hear - Called with each event.
   * @returns A function that stops listening.
   */
  watchEvents(runId: string, hear: (event: StreamEvent) => void): () => void {
    return this.deps.events?.(runId, hear) ?? (() => {});
  }

  /**
   * Hear a room turn's chat events, from its own `turn_start` to its
   * `turn_end`, then its end: what a room reads its turn's answer, waits and
   * canvas changes from (T10). Nothing before the turn is replayed; a watcher
   * set before the run is handed over misses nothing.
   *
   * @param runId - The run.
   * @param hear - Called with each event.
   * @param ended - Called once the events are over, with the error that cut them short.
   * @returns A function that stops listening.
   */
  watchSessionEvents(
    runId: string,
    hear: (event: SessionEvent) => void,
    ended: (err?: Error) => void
  ): () => void {
    return this.deps.sessionEvents?.(runId, hear, ended) ?? (() => {});
  }

  /**
   * Whether a room turn's run is parked on a person right now (an open ask, an
   * approval, a capability hold), as its computer answers it: what a room's
   * late ceiling waits on (DOR-3113).
   *
   * @param runId - The run.
   */
  waitsOnPerson(runId: string): boolean {
    return this.deps.waitsOnPerson?.(runId) ?? false;
  }

  /**
   * A room turn's context, kept in this process until it starts or ends.
   *
   * @param runId - The run.
   */
  roomContextOf(runId: string): RoomTurn['context'] | undefined {
    return this.roomContexts.get(runId);
  }

  /**
   * Hear every committed status change of the runs `filter` names (all, when
   * absent), the creation of a run the runtime opened included, and every
   * change of a run's `waitingOnPerson`, as the run reads
   * after the transaction that changed it. One run may be heard more than once
   * in one status. A
   * listener that throws is logged and never stops the others.
   *
   * @param hear - Called with the run.
   * @param filter - One run, one chat, or every run.
   * @returns A function that stops listening.
   */
  watch(hear: (run: TurnRun) => void, filter?: RunWatchFilter): () => void {
    const watcher = {
      filter: filter && 'sessionId' in filter ? { sessionId: chatKeyOf(filter.sessionId) } : filter,
      hear,
    };
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  /**
   * Read a run's words back from where its caller keeps them under a source
   * kind. One owner per kind; registering again replaces it.
   *
   * @param kind - The `<kind>` of the `sourceRef`s it reads.
   * @param source - The reader.
   * @returns A function that unregisters it.
   */
  registerSource(kind: string, source: WordSource): () => void {
    this.sources.set(kind, source);
    return () => {
      if (this.sources.get(kind) === source) this.sources.delete(kind);
    };
  }

  /**
   * Whether a run's words can be asked for: it has no source, or its source's
   * kind has a registered reader. A reader not registered yet (early in a
   * boot) is not the same as words that are gone.
   *
   * @param run - The run.
   */
  canReadWords(run: Pick<TurnRun, 'id' | 'sourceRef'>): boolean {
    if (this.words.has(run.id) || run.sourceRef === null) return true;
    return this.sources.has(run.sourceRef.slice(0, run.sourceRef.indexOf(':')));
  }

  /**
   * A run's words: this process's copy, else its source, else what its open
   * start keeps (§3.7). `undefined` once none has them (a restart took this
   * process's copy, the source let them go, or there never was another).
   *
   * @param run - The run.
   */
  wordsOf(run: Pick<TurnRun, 'id' | 'sourceRef' | 'sessionId'>): string | undefined {
    const held = this.words.get(run.id);
    if (held !== undefined) return held;
    if (run.sourceRef === null) return composerWordsOf(this.deps.effects, run.id);
    const colon = run.sourceRef.indexOf(':');
    return this.sources
      .get(run.sourceRef.slice(0, colon))
      ?.read(run.sourceRef.slice(colon + 1), run);
  }

  /**
   * The folder a run was started for, as its `start_turn` keeps it.
   *
   * @param runId - The run.
   */
  cwdOf(runId: string): string | undefined {
    const start = this.deps.effects
      .listForRun(runId)
      .find((effect) => effect.kind === 'start_turn');
    const parsed = StartPayloadSchema.safeParse(start?.payload);
    return parsed.success ? parsed.data.cwd : undefined;
  }

  /**
   * The run of a queue row, by the row's id, the row present or gone: how a
   * row an earlier version queued in a chat finds the run adoption gave it.
   *
   * @param queueMessageId - The queue row's id.
   */
  runOfQueueRow(queueMessageId: string): TurnRun | undefined {
    return this.deps.runs.findByQueueMessage(queueMessageId);
  }

  /**
   * Whether a chat's queue still holds a row by this id: a message an earlier
   * version queued in the chat, which the queue still starts.
   *
   * @param rowId - The queue row's id.
   */
  waitsInQueue(rowId: string): boolean {
    return this.deps.queueRowExists?.(rowId) ?? false;
  }

  /**
   * The mini app a run's source names, when it has one.
   *
   * @param run - The run.
   */
  appOf(
    run: Pick<TurnRun, 'sourceRef' | 'sessionId'>
  ): { extensionId: string; name: string } | undefined {
    if (run.sourceRef === null) return undefined;
    const colon = run.sourceRef.indexOf(':');
    return this.sources
      .get(run.sourceRef.slice(0, colon))
      ?.app?.(run.sourceRef.slice(colon + 1), run);
  }

  /**
   * Let a run's words go wherever its caller keeps them: this process's copy
   * and its source's (`WordSource.forget`).
   *
   * @param run - The run.
   */
  forgetWords(run: Pick<TurnRun, 'id' | 'sourceRef' | 'sessionId'>): void {
    this.words.delete(run.id);
    this.roomContexts.delete(run.id);
    if (run.sourceRef === null) return;
    const colon = run.sourceRef.indexOf(':');
    this.sources.get(run.sourceRef.slice(0, colon))?.forget?.(run.sourceRef.slice(colon + 1), run);
  }

  /**
   * Whether a run's source builds its turn at hand-over (T10b).
   *
   * @param run - The run.
   */
  builds(run: Pick<TurnRun, 'sourceRef'>): boolean {
    return this.sourceOf(run)?.source.build !== undefined;
  }

  /**
   * Build a run's turn through its source. See {@link WordSource.build}.
   *
   * @param run - The run.
   * @param start - Its saved start.
   */
  async build(run: TurnRun, start: StartPayload): Promise<BuiltTurn> {
    const found = this.sourceOf(run);
    if (!found?.source.build) return { kind: 'nothing', why: 'start_lost' };
    return found.source.build(found.id, run, start);
  }

  /**
   * Tell a run's source what became of its built turn. Never throws.
   *
   * @param run - The run.
   * @param result - The computer face's answer, or `undefined`.
   */
  handed(run: TurnRun, result: HandOverResult | undefined): void {
    const found = this.sourceOf(run);
    try {
      found?.source.handed?.(found.id, run, result);
    } catch (err) {
      logger.warn('[runs] a word source could not hear its hand-over', {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Whether a run's source declares itself protected (T11b).
   *
   * @param run - The run.
   */
  isProtected(run: Pick<TurnRun, 'sourceRef'>): boolean {
    return this.sourceOf(run)?.source.protected === true;
  }

  /**
   * Whether a `queued` protected run's claim is made, asked of its source. A
   * run that is not protected is never claimed.
   *
   * @param run - The run.
   */
  claimed(run: TurnRun): boolean {
    const found = this.sourceOf(run);
    return found?.source.protected === true && found.source.claimed?.(found.id, run) === true;
  }

  /**
   * Give a protected run's claim back, inside the caller's transaction. See
   * {@link WordSource.giveBack}.
   *
   * @param run - The run.
   */
  giveBack(run: TurnRun): void {
    const found = this.sourceOf(run);
    if (found?.source.protected) found.source.giveBack?.(found.id, run);
  }

  /**
   * A run went back in line, or was handed back while `queued`, with its
   * cause: its protected source hears it, inside the move's transaction.
   *
   * @param run - The run, `queued`.
   * @param cause - Why, when the writer said.
   */
  backInLine(run: TurnRun, cause: RequeueCause | undefined): void {
    const found = this.sourceOf(run);
    if (found?.source.protected) found.source.backInLine?.(found.id, run, cause);
  }

  /**
   * A run ended after `started`: its protected source settles its record,
   * inside the transaction that writes the ending.
   *
   * @param run - The run, `ended`.
   */
  endedAfterStart(run: TurnRun): void {
    const found = this.sourceOf(run);
    if (found?.source.protected) found.source.endedAfterStart?.(found.id, run);
  }

  /**
   * A preview, read-only (DOR-5190): what admission would do about the account
   * of an agent's run that opens a chat, asked before the caller starts it:
   * stay on the account it was going to use, move to another, or neither. It
   * never writes, moves or decides anything. A caller that cannot wait (a
   * beat) or move (the relay's delivery of a task) uses it only to choose
   * whether and how to start; admission's answer at the start is the one
   * acted on. Never throws; nothing known answers `stay`.
   *
   * @param probe - The run's chat, runtime, folder, hinted account and agent;
   *   whether its task runs only on its own account; whether its chat's last
   *   turn ran into a limit; `freshChat` when the caller would open a new
   *   chat rather than keep the one it names; and `carriesOn` when the caller
   *   keeps the chat unless its account is out, and then carries its work on in
   *   a new one (a room seat).
   */
  async previewAccount(probe: AccountPreviewProbe): Promise<AccountPreview> {
    const { pinned, afterLimit, freshChat, carriesOn, ...question } = probe;
    const face = this.deps.computer?.();
    const facts = face?.accountFacts ? await face.accountFacts(question) : NO_ACCOUNT_LEDGER;
    const settings = this.deps.accountSettings?.() ?? { mainForAgents: false };
    const now = (this.deps.now ?? Date.now)();
    return previewAccountOf(facts, { pinned, afterLimit, freshChat, carriesOn, now }, settings);
  }

  /**
   * Take back a run that still waits for an account with room (`account_out`,
   * DOR-5190), because its caller has a newer one to run instead (a task's
   * next fire). A run doing anything else is left alone.
   *
   * @param sourceRef - Where the run's caller keeps its words.
   * @param why - What ended it, kept in `ending_detail`.
   * @returns Whether a waiting run was taken back.
   */
  withdrawAccountWait(sourceRef: string, why: string): boolean {
    const run = this.deps.runs.findBySource(sourceRef);
    if (run?.status !== 'queued' || run.waitReason !== 'account_out') return false;
    return this.withdraw(run.id, why);
  }

  /**
   * Tell a run's source that admission moved it to another account. Never throws.
   *
   * @param run - The run.
   * @param move - The move.
   */
  accountMoved(run: TurnRun, move: AccountMove): void {
    const found = this.sourceOf(run);
    try {
      found?.source.accountMoved?.(found.id, run, move);
    } catch (err) {
      logger.warn('[runs] a word source could not record an account move', {
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Tell a run's source it started (or ended after starting), after the
   * record's own write. Never throws.
   *
   * @param run - The run, as moved.
   */
  started(run: TurnRun): void {
    const found = this.sourceOf(run);
    if (!found?.source.started) return;
    queueMicrotask(() => {
      try {
        found.source.started?.(found.id, run);
      } catch (err) {
        logger.warn('[runs] a word source could not mark a started turn', {
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  /**
   * The `source_ref` a continuation of `dead` is made under, when its source
   * answers one ({@link WordSource.continuationRef}).
   *
   * @param dead - The run a restart cut.
   */
  continuationRefOf(dead: TurnRun): string | undefined {
    const found = this.sourceOf(dead);
    return found?.source.continuationRef?.(found.id, dead);
  }

  private sourceOf(
    run: Pick<TurnRun, 'sourceRef'>
  ): { source: WordSource; id: string } | undefined {
    if (run.sourceRef === null) return undefined;
    const colon = run.sourceRef.indexOf(':');
    const source = this.sources.get(run.sourceRef.slice(0, colon));
    return source ? { source, id: run.sourceRef.slice(colon + 1) } : undefined;
  }

  /**
   * Hand a run a restart ended to its source, when the source keeps its
   * caller's record of it (`WordSource.ended`): the caller's own path is then
   * the one that tells whoever asked, so no person's notice is written for it.
   *
   * @param run - The run, `ended` or `cancelled`, of a boot that is gone.
   * @param told - False past the age bound.
   * @returns Whether the source took it.
   */
  endedUnwatched(run: TurnRun, told: boolean): boolean {
    if (run.sourceRef === null) return false;
    const colon = run.sourceRef.indexOf(':');
    const source = this.sources.get(run.sourceRef.slice(0, colon));
    if (!source?.ended) return false;
    source.ended(run.sourceRef.slice(colon + 1), run, told);
    return true;
  }

  /**
   * Whether the run record still owes the caller whose words wait at this
   * source the run's ending: its run is live or waiting, or ended by a
   * restart and not decided yet (§7.3). Such a run's ending reaches its
   * caller through {@link endedUnwatched}, so nothing else ends it.
   *
   * @param sourceRef - Where the caller keeps the words (`<kind>:<id>`).
   */
  owesEnding(sourceRef: string): boolean {
    const run = this.deps.runs.findBySource(sourceRef);
    if (!run) return false;
    return !RUN_ENDS.has(run.status) || (run.status === 'ended' && isUndecided(run));
  }

  /**
   * A run moved (inside its transaction): forget its words once it no longer
   * waits to start, and tell the watchers after the transaction commits.
   *
   * @param run - The run, as stored after the move.
   */
  moved(run: TurnRun): void {
    if (run.status === 'cancelled' && run.sourceRef !== null) {
      const colon = run.sourceRef.indexOf(':');
      this.sources
        .get(run.sourceRef.slice(0, colon))
        ?.endedWithoutTurn?.(run.sourceRef.slice(colon + 1), run);
    }
    // Kept until the run can no longer come back to `queued`: a pause can cut
    // its turn even after the runtime's first event (transition 15).
    if (RUN_ENDS.has(run.status)) {
      this.words.delete(run.id);
      // A wake's words leave its payload with the run (§6.2).
      if (run.sourceRef?.startsWith(`${WAKE_SOURCE}:`)) {
        letGoOfWakeWords(this.deps.effects, run.sourceRef.slice(WAKE_SOURCE.length + 1));
      }
      this.roomContexts.delete(run.id);
    }
    if (this.watchers.size === 0) return;
    // After the synchronous transaction it was called inside: a rolled-back
    // move is then read as it really stands, never as it was asked for.
    queueMicrotask(() => this.tell(run.id));
  }

  /**
   * A run the runtime opened was created, or a run's `waitingOnPerson`
   * changed, though no transition moved it (§3.4.1): tell the watchers after
   * the transaction commits, as {@link moved} does.
   *
   * @param runId - The run.
   */
  readingChanged(runId: string): void {
    if (this.watchers.size === 0) return;
    queueMicrotask(() => this.tell(runId));
  }

  /**
   * A waiting run moved to another chat (inside its transaction): after it
   * commits, the watchers of the chat it left hear that it left, and the new
   * chat's hear that it arrived, each reading the run as it stands now.
   *
   * @param runId - The run.
   * @param fromChat - The chat it left.
   */
  changedChat(runId: string, fromChat: string): void {
    if (this.watchers.size === 0) return;
    queueMicrotask(() => this.tell(runId, fromChat));
  }

  /** Tell the watchers how a run reads now, and those of a chat it left. */
  private tell(runId: string, leftChat?: string): void {
    const run = this.deps.runs.get(runId);
    if (!run) return;
    for (const { filter, hear } of [...this.watchers]) {
      if (filter && 'runId' in filter && filter.runId !== run.id) continue;
      if (filter && 'sessionId' in filter && ![run.sessionId, leftChat].includes(filter.sessionId))
        continue;
      try {
        hear(run);
      } catch (err) {
        logger.warn('[runs] a run watcher threw', {
          runId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * A waiting run's place among its chat's runs without a queue row, 1-based
   * (§4.6): the order of the chat's open `start_turn` effects.
   */
  private queuePositionOf(run: TurnRun): number {
    const place = this.deps.effects.openStartRunsOf(run.sessionId).indexOf(run.id);
    return place === -1 ? 1 : place + 1;
  }
}
