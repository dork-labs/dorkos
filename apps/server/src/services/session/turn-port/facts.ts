/**
 * The facts sink: the one way turn code tells the run record what happened to
 * a turn (spec `turns-survive-restarts` §3.1, §4.7; DOR-5159).
 *
 * Turn code never imports `services/runs`, which owns the record (§4.2); the
 * run record registers itself here at startup, and the dispatcher, the queue
 * store and the runtime-turn projector report through what it registered. That
 * keeps the import direction space → computer only, and it is why every
 * payload here is plain data: the sink is the in-process form of the facts a
 * remote computer will send over the wire (§3.6, item 5).
 *
 * Two halves:
 *
 * - {@link TurnFactsSink.report} takes the port's own {@link RunFact}s:
 *   `started`, `delivered`, `ended` and the rest, keyed by run id.
 * - {@link TurnFactsSink.dispatcher} takes the moments only this computer's
 *   dispatcher has (§4.7): a message taken into its queue, a launch beginning,
 *   words going back in line, a queue row leaving, a pause cutting a turn. A
 *   remote computer has no such moments; its space side writes them itself.
 *
 * **Every call is synchronous** and lands in the record in the same step as
 * the dispatcher decision it describes. A call made while a queue-store
 * transaction is open joins that transaction (one `better-sqlite3` connection
 * nests it as a savepoint), which is how a queue row and its run change
 * together. With no sink registered (most unit tests, or a host that never
 * wired the record) every call is skipped and the dispatcher behaves exactly
 * as it did before the record existed.
 *
 * @module services/session/turn-port/facts
 */
import type { ComputerRecord, ComputerRecordKind } from '@dorkos/shared/computer-records';
import type { RunFact, TurnOrigin, WaitReason, RunEnding } from '@dorkos/shared/turn-port';

/**
 * What the record answers when a launch begins (§4.7, transition 4).
 *
 * - `starting`: no other run of the chat is live; this run is now `starting`.
 * - `queued`: another run of the chat is `starting`; this launch goes on and
 *   stays `queued`, and its own `turn_start` writes 4 and 7 together.
 * - `busy`: another run of the chat is `started` or `running`. The launch
 *   must not go on: it re-parks and waits for that run to settle (one writer
 *   per chat, §5). `retryAt` (epoch ms) is set when that run is another
 *   boot's: nothing in this process will settle it, and it is retired once its
 *   lease runs out, so the launch looks again then.
 */
export type LaunchVerdict =
  | { kind: 'starting' }
  | { kind: 'queued' }
  | { kind: 'busy'; retryAt?: number }
  /** The run already ended without starting (cancelled, superseded): the launch is dropped. */
  | { kind: 'gone' };

/**
 * Why queue rows are leaving the table, which decides what becomes of a run
 * that still waits on one (§4.7, the row for transition 5).
 *
 * - `removed`: a person took it off, Stop cleared the queue, or a recovered
 *   row was given up before its launch began. A `queued` run is cancelled; a
 *   run whose launch is under way is left for that launch to end.
 * - `session_gone`: its chat went away. As `removed`.
 * - `cancelled`: the words will not run, whatever the launch was doing (a
 *   private message refused at its final check, a recovered row given up
 *   after a failed start). A `queued` or `starting` run is cancelled.
 * - `outcome_unknown`: a private message's attempt may have reached the
 *   runtime and nobody can tell (§4.7, the private-message row). A `starting`
 *   run is cancelled; one an earlier boot left `started` or `running` ends
 *   `process_died` (a `running` one is reached by its row's id, though
 *   `delivered` deleted the row), and one already retired is marked. Its
 *   words are never replayed or carried on, whichever it was.
 */
export type QueueRowExit = 'removed' | 'session_gone' | 'cancelled' | 'outcome_unknown';

/** How a turn ended, as the session's projector read its `turn_end` (§4.4). */
export interface ObservedTurnEnd {
  /** The ending, as observed. Never `shutdown` or `process_died`: those are not a `turn_end`. */
  ending: Exclude<RunEnding, 'shutdown' | 'process_died'>;
  /**
   * When the chat's usage limit began, if it holds one: the turn ended
   * `limited` when that limit began during it.
   */
  limitSince?: string;
}

/** The Mac dispatcher's moments, each one write (or none) on the run record (§4.7). */
export interface DispatcherRunFeed {
  /**
   * The dispatcher accepted a message (transition 1). Called inside the
   * transaction that writes its queue row, when it has one.
   *
   * @param input.chatKey - The chat, by the id its queue rows are kept under.
   * @param input.origin - What started it; `null` when nobody recorded it.
   * @param input.queueMessageId - Its queue row, when it has one.
   * @param input.sourceRef - Where its words really are (`source_ref`, §4.1), when the row
   *   holds only a placeholder: a protected source's message.
   * @param input.startKey - The key its source made it under (§6.4), when it has one.
   * @returns The new run's id.
   */
  accept(input: {
    chatKey: string;
    origin: TurnOrigin | null;
    queueMessageId?: string;
    sourceRef?: string;
    startKey?: string;
  }): string;
  /**
   * A run the turn port handed over took its words into the queue: the row
   * is recorded on the run (§4.7, write 1). Called inside the transaction
   * that writes the row.
   *
   * @param runId - The run the port saved.
   * @param queueMessageId - Its queue row.
   * @returns False when the run no longer waits (it was taken back while its
   *   hand-over was under way): the row must not stay.
   */
  queueRowTaken(runId: string, queueMessageId: string): boolean;
  /**
   * The turn port's run whose words stay at their source started no turn and
   * goes back to the space side: `queued` again (transition 8 from
   * `starting`), its `start_turn` back to `pending` so it is handed over for
   * a new launch (§6.2).
   *
   * @param runId - The run.
   */
  handBack(runId: string): void;
  /**
   * The chat's busy state may have ended: called where the dispatcher wakes
   * its pump for that chat, so a protected run waiting `chat_busy` on the space
   * side is tried again at that state's own wake, not only at the worker's
   * backoff (T11b, §4.7 "Never parked").
   *
   * @param chatKey - The chat, by the id its queue rows are kept under.
   */
  chatMayBeFree?(chatKey: string): void;
  /**
   * Whether a run is `starting` now: the record's half of a protected launch's
   * last check at the line (T11b, §4.7).
   *
   * @param runId - The run.
   */
  runStarting?(runId: string): boolean;
  /**
   * The chat's live run (`starting`, `started` or `running`), by id: what the
   * computer face reads before it takes a run whose words stay at their
   * source (§3.1, `chat_busy`).
   *
   * @param chatKey - The chat, by the id its queue rows are kept under.
   */
  liveRunOf(chatKey: string): string | undefined;
  /**
   * Whether someone asked the run to stop (its saved stop request, a pause's
   * aside): read last before its runtime is called, so a turn stopped while it
   * was starting does no work at all (DOR-5562).
   *
   * @param runId - The run.
   */
  stopAsked(runId: string): boolean;
  /**
   * Whether any stop was asked for the run, by whatever door (a Stop, a
   * pause): how its turn is counted when it ends (DOR-5015). Unlike
   * {@link stopAsked}, a pause counts.
   *
   * @param runId - The run.
   */
  anyStopAsked(runId: string): boolean;
  /**
   * The run of a queue row this process is adopting: the one its acceptance
   * wrote, its `paused` wait cleared (transition 3) since a re-arm is what a
   * resume does; or, for a row an earlier build accepted, a new one
   * (transition 1).
   *
   * @param input.chatKey - The chat, by the id its queue rows are kept under.
   * @param input.queueMessageId - The row.
   * @returns The run's id.
   */
  runOfQueueRow(input: { chatKey: string; queueMessageId: string }): string;
  /**
   * A queued run waits for a reason (transition 3), or stops waiting (`null`).
   *
   * @param runId - The run.
   * @param reason - Why it waits now, or `null`.
   */
  waiting(runId: string, reason: WaitReason | null): void;
  /**
   * A launch begins: read the record and write `starting` only when no other
   * run of the chat is live (transition 4). See {@link LaunchVerdict}.
   *
   * @param runId - The launching run.
   */
  launchBegins(runId: string): LaunchVerdict;
  /**
   * The launch ended with no turn and the words go back in line (transition
   * 8). Nothing is written for a run that is not `starting`.
   *
   * @param runId - The run.
   */
  backInLine(runId: string): void;
  /**
   * The words will not run: cancelled from `queued` (5) or `starting` (9).
   * Nothing is written for a run already past those.
   *
   * @param runId - The run.
   * @param why - What ended it, kept in `ending_detail`.
   */
  cancel(runId: string, why: string): void;
  /**
   * A protected run a gone boot's death ended after `started` (T11b): it is
   * marked `outcome_unknown`, so recovery never carries it on (§7.3).
   *
   * @param runId - The run, just ended.
   * @returns Whether it was such a run and is now marked.
   */
  outcomeUnknownAfterDeadBoot(runId: string): boolean;
  /**
   * A protected run whose receipt nobody can know the outcome of (T11b): a
   * `queued` or `starting` run is cancelled `outcome_unknown`; one a gone boot
   * left `started` or `running` ends in doubt. This boot's own live turn runs on.
   *
   * @param runId - The run.
   */
  outcomeUnknown(runId: string): void;
  /**
   * A protected run's page moved to another chat (T11b): a `queued` run moves
   * with it. A run already handed over stays where its turn is.
   *
   * @param runId - The run.
   * @param toChatKey - The chat it waits in now.
   */
  moveQueued(runId: string, toChatKey: string): void;
  /**
   * A waiting row's words joined another run's turn (transition 6). Called
   * inside the transaction that removes the row.
   *
   * @param queueMessageId - The folded row.
   */
  supersedeRow(queueMessageId: string): void;
  /**
   * A run the turn port handed over landed without a turn of its own: a
   * native steer joined the running turn, or a stage was appended or folded
   * into the next one (spec §3.8). A `queued` run is `superseded` in this
   * same step (transition 6), and its `start_turn` ends `done`, so none is
   * left waiting to run its words a second time.
   *
   * @param runId - The run the port saved.
   */
  landedWithoutTurn(runId: string): void;
  /**
   * Queue rows are leaving the table: each still-waiting run is ended as
   * {@link QueueRowExit} says. Called inside the transaction that deletes them.
   *
   * @param queueMessageIds - The rows.
   * @param why - Why they leave.
   */
  queueRowsLeaving(queueMessageIds: readonly string[], why: QueueRowExit): void;
  /**
   * One queue row moved to another chat's queue; the run that waits on it
   * moves with it. Called inside the transaction that moves the row.
   *
   * @param queueMessageId - The row.
   * @param toChatKey - The chat it now waits on.
   */
  queueRowMoved(queueMessageId: string, toChatKey: string): void;
  /**
   * A chat's queue was reordered, so a waiting run's place in line changed
   * (`queuePosition`, §4.6). No run is written; every window is told.
   *
   * @param chatKey - The chat, by the id its queue rows are kept under.
   */
  queueReordered(chatKey: string): void;
  /**
   * The chat's `turn_end` was ingested: record its ending on the chat's
   * `started` or `running` run at once, before its status moves at settle.
   *
   * @param chatKey - The chat.
   * @param observed - What the `turn_end` said.
   */
  turnEnded(chatKey: string, observed: ObservedTurnEnd): void;
  /**
   * The run's agent acted (a text, a tool call, a held card) and no pause
   * holds its turn, so no pause can put it back any more: its person's
   * "finished" is told at `turn_end`, not at settle (§4.7). Keyed by the run,
   * whose id a rekey never changes.
   *
   * @param runId - The run.
   */
  turnActed(runId: string): void;
  /**
   * A pause cut the run's turn before the agent did anything and its row is
   * back in line, held (transitions 14 and 15).
   *
   * @param runId - The run.
   */
  pauseCut(runId: string): void;
  /**
   * The chat's queue rows moved to a new id; its runs move with them.
   *
   * @param fromChatKey - The id they were kept under.
   * @param toChatKey - The id they are kept under now.
   */
  rekeyChat(fromChatKey: string, toChatKey: string): void;
  /**
   * The chat's work went on in a new chat on another account (a carry-over),
   * reported once the new chat has started: what it waited on moves there
   * (spec `one-wake-and-watchers` §6.7). The run record keeps no runs for it;
   * the wake store's handler is added in `services/runs/wakes/wake-facts.ts`.
   *
   * @param fromChatKey - The old chat, by the id its queue rows are kept under.
   * @param toChatKey - The new chat, the same way.
   */
  chatCarried(fromChatKey: string, toChatKey: string): void;
  /**
   * The chat is gone: its queue rows were reaped as `session_gone`, by the
   * sweep or the boot reconcile. What it waited on ends, and nobody is told
   * (spec `one-wake-and-watchers` §6.7). Called inside the reap's transaction.
   * The run record ends the chat's runs through `queueRowsLeaving`, not here;
   * the wake store's handler is added in `services/runs/wakes/wake-facts.ts`.
   *
   * @param chatKey - The chat, by the id its queue rows are kept under.
   */
  chatGone(chatKey: string): void;
}

/** Where the turn code's facts go: the run record, registered at startup. */
export interface TurnFactsSink {
  /**
   * One fact about a run, in the port's vocabulary.
   *
   * @param fact - What happened.
   */
  report(fact: RunFact): void;
  /** The Mac dispatcher's own moments. */
  readonly dispatcher: DispatcherRunFeed;
  /**
   * One record a computer reports beside its run facts (spec
   * `computer-side-starts-alone` §5.5): every field a claim the record checks.
   * Optional so a test's sink need not take records; a boot whose turn code
   * produces records refuses to go on without one ({@link requireRecordSink}).
   *
   * @param record - What the computer reports.
   */
  record?(record: ComputerRecord): void;
  /**
   * Whether {@link record} writes this kind. A sink without it takes only
   * `background_work_registered`; a boot whose producers report a kind the
   * sink does not take refuses to go on ({@link requireRecordSink}).
   *
   * @param kind - A record kind.
   */
  takes?(kind: ComputerRecordKind): boolean;
}

let sink: TurnFactsSink | undefined;

/** The turn code that reports records, by name, with the kinds each reports, declared as each module loads. */
const recordProducers = new Map<string, Set<ComputerRecordKind>>();

/** A record was reported with no sink that takes records: never dropped silently. */
export class RecordSinkMissingError extends Error {
  /**
   * Name the producer and the kind.
   *
   * @param producer - The producer that reported it.
   * @param kind - The record's kind.
   */
  constructor(
    readonly producer: string,
    readonly kind: ComputerRecordKind
  ) {
    super(`No facts sink takes records; ${producer} reported ${kind}.`);
    this.name = 'RecordSinkMissingError';
  }
}

/** The boot's sink takes records, but not every kind a producer reports (R4 per kind). */
export class RecordKindUntakenError extends Error {
  /**
   * Name each producer and kind no sink takes.
   *
   * @param gaps - Each producer and the kind no sink takes, as sentences.
   */
  constructor(readonly gaps: readonly string[]) {
    super(`The facts sink does not take every record kind: ${gaps.join('. ')}.`);
    this.name = 'RecordKindUntakenError';
  }
}

/**
 * Declare a record producer, and get the one way it reports (security R4).
 * A record is never dropped: reporting one with no sink that takes records
 * throws. The boot makes that impossible in production, by calling
 * {@link requireRecordSink} once the run record is composed and before any
 * turn can start.
 *
 * @param name - The producer, as a boot failure names it.
 * @param kinds - The record kinds it reports.
 * @returns Reports one record to the sink; throws {@link RecordSinkMissingError} when no sink takes records.
 */
export function recordProducer(
  name: string,
  kinds: readonly ComputerRecordKind[]
): (record: ComputerRecord) => void {
  const declared = recordProducers.get(name) ?? new Set<ComputerRecordKind>();
  for (const kind of kinds) declared.add(kind);
  recordProducers.set(name, declared);
  return (record) => {
    if (!sink?.record) throw new RecordSinkMissingError(name, record.kind);
    sink.record(record);
  };
}

/**
 * Refuse to boot when turn code produces records and no sink takes them
 * (security R4): the composition-time check, called by each boot right after
 * it composes the run record.
 *
 * @throws Naming every producer, when one is declared and no sink takes records.
 * @throws Naming each producer and kind, when the sink takes records but not a kind one reports.
 */
export function requireRecordSink(): void {
  if (recordProducers.size === 0) return;
  if (!sink?.record) {
    throw new Error(
      `No facts sink takes records, but these record producers are loaded: ${[...recordProducers.keys()].sort().join(', ')}.`
    );
  }
  const takes = sink.takes?.bind(sink) ?? ((kind) => kind === 'background_work_registered');
  const gaps = [...recordProducers]
    .flatMap(([name, kinds]) =>
      [...kinds].filter((kind) => !takes(kind)).map((kind) => [name, kind])
    )
    .map(([name, kind]) => `${name} reports ${kind}; no sink takes it`)
    .sort();
  if (gaps.length > 0) throw new RecordKindUntakenError(gaps);
}

/**
 * The runs whose in-memory owner this process holds right now: a launch under
 * way or a turn it opened, from the dispatcher's launch to its end, and a
 * runtime's own turn while it is projected. The run record renews only these
 * runs' leases, and retires a live run of this boot that is not here (a write
 * that failed left it live), so one failed write cannot hold a chat for the
 * life of the process.
 */
const heldRuns = new Set<string>();

/**
 * This process holds the run's in-memory owner from now on.
 *
 * @param runId - The run.
 */
export function holdRun(runId: string): void {
  heldRuns.add(runId);
}

/**
 * This process no longer holds the run's in-memory owner.
 *
 * @param runId - The run.
 */
export function releaseRun(runId: string): void {
  heldRuns.delete(runId);
}

/**
 * Whether this process holds the run's in-memory owner.
 *
 * @param runId - The run.
 */
export function isRunHeld(runId: string): boolean {
  return heldRuns.has(runId);
}

/**
 * Forget every held run.
 *
 * @internal Exported for testing only, through `resetMessageDispatcher`.
 */
export function forgetHeldRuns(): void {
  heldRuns.clear();
}

/** Which agent lives in a folder, handed in at boot; see {@link setRunAgentResolver}. */
let agentOfFolder: ((folder: string) => string | undefined) | undefined;

/**
 * Hand turn code the lookup from an agent's folder to its Mesh id, so a run the
 * dispatcher launches records its agent on its `started` fact (Security's
 * fast follow to C10-4). Startup wires it with Mesh; without it a run records
 * no agent, as before.
 *
 * @param resolve - The folder-to-agent lookup, or `undefined` to clear it.
 */
export function setRunAgentResolver(
  resolve: ((folder: string) => string | undefined) | undefined
): void {
  agentOfFolder = resolve;
}

/**
 * The agent a turn runs as, from the folder its DorkOS tools are bound to.
 *
 * @param folder - The agent's folder the turn was dispatched as, if any.
 * @returns The agent's id, or `undefined` when there is no folder or no agent there.
 */
export function runAgentOf(folder: string | undefined): string | undefined {
  return folder ? agentOfFolder?.(folder) : undefined;
}

/**
 * The `started` fact's `folderAgentId` (spec `turns-survive-restarts` §3.4.1,
 * T17b), ready to spread: the agent whose home the turn's folder belongs to,
 * by the same lookup over the folder the turn runs in rather than the agent it
 * was dispatched as. For labels and grouping only; it never decides what a
 * turn may do. Empty when the folder is in no agent's home.
 *
 * @param cwd - The folder the turn runs in, if known.
 */
export function folderAgentField(cwd: string | undefined): { folderAgentId?: string } {
  const folderAgentId = cwd ? agentOfFolder?.(cwd) : undefined;
  return folderAgentId !== undefined ? { folderAgentId } : {};
}

/**
 * Register (or clear) the run record as the sink. Called once at startup by
 * `services/runs`; `undefined` clears it (test isolation).
 *
 * @param next - The sink, or `undefined`.
 */
export function setTurnFactsSink(next: TurnFactsSink | undefined): void {
  sink = next;
}

/** The registered sink, or `undefined` when no run record is wired. */
export function turnFacts(): TurnFactsSink | undefined {
  return sink;
}
