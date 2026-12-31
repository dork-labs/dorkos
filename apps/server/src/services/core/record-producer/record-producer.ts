/**
 * How turn code reports a computer record (spec `computer-side-starts-alone`
 * §5.5, step C13): the one list of record producers, each with the kinds it
 * reports, and the slot the facts sink fills. A leaf port (listed in `PORTS`,
 * `eslint-rules/import-boundary.js`): every runtime that reports a record
 * imports it, and it imports no domain, only types from `packages/shared`.
 *
 * `session/turn-port/facts.ts` fills the slot when the run record registers
 * its sink, and its boot check (`requireRecordSink`) reads this list. A notice
 * producer (step C13-3) declares itself here too ({@link noticeProducer}).
 *
 * @module services/core/record-producer/record-producer
 */
import type {
  ComputerRecord,
  ComputerRecordActor,
  ComputerRecordKind,
  ComputerRecordOf,
} from '@dorkos/shared/computer-records';

/** What a reported record goes to: the facts sink's record half. */
export interface RecordSinkSlot {
  /**
   * One record a computer reports.
   *
   * @param record - What the computer reports.
   */
  record?(record: ComputerRecord): void;
}

let slot: RecordSinkSlot | undefined;

/** The turn code that reports records, by name, with the kinds each reports, declared as each module loads. */
const recordProducers = new Map<string, Set<ComputerRecordKind>>();

/**
 * A record was reported with no sink that takes records: never dropped silently.
 *
 * @internal Exported for testing.
 */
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

/**
 * Put the facts sink in the slot, or clear it. Called only by `setTurnFactsSink`.
 *
 * @param next - The sink, or `undefined`.
 */
export function setRecordSinkSlot(next: RecordSinkSlot | undefined): void {
  slot = next;
}

/** Every declared producer, by name, with the kinds it reports. */
export function declaredRecordProducers(): ReadonlyMap<string, ReadonlySet<ComputerRecordKind>> {
  return recordProducers;
}

/**
 * Declare a record producer, and get the one way it reports (security R4).
 * A record is never dropped: reporting one with no sink that takes records
 * throws. The boot makes that impossible in production, by calling
 * `requireRecordSink` once the run record is composed and before any turn
 * can start.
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
    if (!slot?.record) throw new RecordSinkMissingError(name, record.kind);
    slot.record(record);
  };
}

/**
 * A chat's live run on this computer, and who acts in it as its home recorded
 * the run: its agent, or its runtime when it has none (step W14).
 */
export interface ChatRun {
  /** The run. */
  runId: string;
  /** Who acts in it: the record's actor. */
  actor: ComputerRecordActor;
  /** The run has ended and nothing has replaced it: only a chat's rename, and what the work it left running does, still name it. */
  ended?: true;
}

/** The read that answers a chat's live run; none until startup hands it in. */
let liveRunRead: LiveRunRead | undefined;

/**
 * Answers a chat's live run and its actor, or the run that ended last while this process remembers
 * it. With `stored`, a chat with neither answers the last ended run its record keeps.
 */
export type LiveRunRead = (chatId: string, stored?: boolean) => ChatRun | undefined;

/** Producer and chat (and what it was about) already logged as having no run, each logged once. */
const toldNoRun = new Set<string>();
const TOLD_NO_RUN_MAX = 1_000;

/**
 * Hand in the read of a chat's live run (step W14); `undefined` takes it back.
 * It holds one live run per chat: a new turn's hold replaces the old entry
 * (`session/turn-port/live-runs.ts`), so a replaced run is never named.
 *
 * @param read - A chat's live run and its actor, or none.
 */
export function setLiveRunRead(read: LiveRunRead | undefined): void {
  liveRunRead = read;
}

/** Whether a record about a chat can be put on its run. */
export function liveRunReadReady(): boolean {
  return liveRunRead !== undefined;
}

/**
 * What went wrong, for a log line. A failed query's own text lists the values it was given, a
 * tool's input among them, so only the database's reason under it is said.
 */
function failureText(error: unknown): string {
  let reason = error;
  for (let depth = 0; depth < 5 && reason instanceof Error && reason.cause; depth += 1) {
    reason = reason.cause;
  }
  if (!(reason instanceof Error)) return 'unknown error';
  return 'params' in reason ? 'a query failed' : reason.message.slice(0, 200);
}

/**
 * Declare a producer of records about a chat's live run (spec
 * `space-computer-contract` §5.7, step W14), and get the function it reports
 * through. A producer knows only its chat, and another computer's home writes
 * these kinds only on a run, so the run and its actor are read here when the
 * record is reported. With no live run (or before startup hands in the read)
 * nothing is sent, since its home would refuse it, logged once per producer
 * and chat. Recording never fails the work that raised it: a report that
 * throws goes to `warn`.
 *
 * @param name - The producer, as boot's check names it.
 * @param kinds - The record kinds it reports.
 * @param warn - The producer's own logger.
 * @param now - The computer's clock.
 * @param opts - `ended`: report on the run that ended last too, until the chat's next turn;
 *   `'stored'` also when only the chat's record still knows it. `unreadable: 'runless'`: with a
 *   run that cannot be read, send the record with no run rather than nothing.
 * @returns Report one record about a chat, built on its live run, or with `runless` the record
 *   its home keeps with no run (Security's R1 ruling: a helper's tool call after its turn
 *   ended); never throws. It answers whether the record was handed to the sink, so a caller
 *   can keep its own row when not. `about` names what the record is about beside its chat, so a
 *   missing run is logged once for each and a record that is lost can be traced.
 */
export function runRecordProducer(
  name: string,
  kinds: readonly ComputerRecordKind[],
  warn: NoticeWarn,
  now: () => number = Date.now,
  opts: {
    ended?: boolean | 'stored';
    unreadable?: 'runless';
  } = {}
): (
  chatId: string,
  build: (run: ChatRun & { at: number }) => ComputerRecord,
  runless?: (at: number) => ComputerRecord,
  about?: string
) => boolean {
  const report = recordProducer(name, kinds);
  /** Which record a warning is about: its chat, what it names and when, never its words. */
  const lost = (chatId: string, about: string | undefined) => ({
    chatId: chatId.slice(0, 64),
    ...(about !== undefined ? { about: about.slice(0, 128) } : {}),
    at: new Date(now()).toISOString(),
  });
  return (chatId, build, runless, about) => {
    let run: ChatRun | undefined;
    try {
      run = liveRunRead?.(chatId, opts.ended === 'stored');
    } catch (error) {
      // A run record that cannot be read never fails the gate or the turn that reported.
      const kept = opts.unreadable === 'runless' && runless !== undefined;
      const left = kept ? 'names no run' : 'is not sent';
      warn(`[record-producer] the chat’s run could not be read; the record ${left}`, {
        producer: name,
        ...lost(chatId, about),
        error: failureText(error),
      });
      if (!kept) return false;
    }
    const named = run && (!run.ended || opts.ended) ? run : undefined;
    if (!named && runless !== undefined && liveRunRead !== undefined) {
      try {
        report(runless(now()));
        return true;
      } catch (error) {
        warn('[record-producer] a record could not be recorded', {
          producer: name,
          ...lost(chatId, about),
          error: failureText(error),
        });
        return false;
      }
    }
    if (!named) {
      const key = `${name}\n${chatId}\n${about ?? ''}`;
      if (toldNoRun.has(key)) return false;
      toldNoRun.add(key);
      if (toldNoRun.size > TOLD_NO_RUN_MAX) toldNoRun.delete(toldNoRun.values().next().value!);
      warn('[record-producer] no live run for the chat; the record is not sent', {
        producer: name,
        chatId: chatId.slice(0, 64),
        ...(about !== undefined ? { about: about.slice(0, 64) } : {}),
      });
      return false;
    }
    try {
      report(build({ ...named, at: now() }));
      return true;
    } catch (error) {
      warn('[record-producer] a record could not be recorded', {
        producer: name,
        ...lost(chatId, about),
        runId: named.runId,
        error: failureText(error),
      });
      return false;
    }
  };
}

/**
 * The actor of a record this computer's own DorkOS code reports, where no
 * runtime and no agent acted (a relay pin's upkeep, a profile's Forget). With
 * no run and no chat it is attributed to the computer, never to an agent.
 */
export const THIS_COMPUTER: ComputerRecordActor = Object.freeze({
  kind: 'runtime',
  runtime: 'dorkos',
});

/** One audit row, as an audit producer hands it over: `recordAudit`'s input, minus who and where. */
export type AuditEntry = Omit<
  Extract<ComputerRecordOf<'tool_use'>['entry'], { via: 'audit' }>,
  'via'
>;

/**
 * Declare an audit producer (step C13-4) and get the function it reports
 * through. Each row is the computer's own `tool_use` record, with no run or
 * chat; on a Mac the space side writes it with the ambient audit scope's actor,
 * as the direct call did. Recording never fails the work that raised it: a
 * report that throws goes to `warn`.
 *
 * @param name - The producer, as boot's check names it.
 * @param warn - The producer's own logger.
 * @param now - The computer's clock.
 * @returns Report one audit row; never throws.
 */
export function auditProducer(
  name: string,
  warn: NoticeWarn,
  now: () => number = Date.now
): (entry: AuditEntry) => void {
  const report = recordProducer(name, ['tool_use']);
  return (entry) => {
    try {
      report({
        kind: 'tool_use',
        actor: THIS_COMPUTER,
        at: now(),
        entry: { via: 'audit', ...entry },
      });
    } catch (error) {
      warn('[record-producer] an audit row could not be recorded', {
        producer: name,
        kind: 'tool_use',
        action: entry.action,
        error: failureText(error),
      });
    }
  };
}

/** One notice, as a producer hands it over: its kind and that kind's payload. */
export type Notice = ComputerRecordOf<'notice'>['notice'];

/** Who reports a notice, and about which chat. */
export interface NoticeBy {
  /** The agent the notice is about, or the runtime acting for the computer or an agentless chat. */
  actor: ComputerRecordActor;
  /** The chat it is about, when it is about one. */
  chatId?: string;
  /** Whether it also arms the kind's escalation. */
  escalate?: boolean;
}

/** Where a notice producer says a notice could not be recorded: its own logger, handed in. */
export type NoticeWarn = (line: string, data: Record<string, unknown>) => void;

/**
 * Declare a notice producer (step C13-3) and get the function it reports
 * through. A notice carries ids, numbers, times and flags, never words; the
 * space side renders it. Recording never fails the work that raised it: a
 * report that throws goes to `warn`.
 *
 * @param name - The producer, as boot's check names it.
 * @param warn - The producer's own logger.
 * @param now - The computer's clock.
 * @returns Report one notice; never throws.
 */
export function noticeProducer(
  name: string,
  warn: NoticeWarn,
  now: () => number = Date.now
): (notice: Notice, by: NoticeBy) => void {
  const report = recordProducer(name, ['notice']);
  return (notice, by) => {
    try {
      report({
        kind: 'notice',
        actor: by.actor,
        at: now(),
        ...(by.chatId !== undefined ? { chatId: by.chatId } : {}),
        notice,
        ...(by.escalate === true ? { escalate: true } : {}),
      });
    } catch (error) {
      warn('[record-producer] a notice could not be recorded', {
        producer: name,
        kind: 'notice',
        notificationKind: notice.notificationKind,
        error: failureText(error),
      });
    }
  };
}

/** The chat renames' producer, declared as this module loads so boot's check sees it (R4). */
const CHAT_RENAMES = 'chat-renames';
recordProducer(CHAT_RENAMES, ['chat_renamed']);

/** Carries a rename of a chat with no known run; none until startup hands it in. */
let carryRunless: ((from: string, to: string, runSaysSo: boolean) => void) | undefined;

/**
 * Hand in how a rename is carried when its chat has no known run; `undefined` takes it back.
 *
 * @param next - Carries the old id's level and marks to the new id, and writes their row. Also
 *   told of a rename the chat's run already says (`runSaysSo`).
 */
export function setRunlessRenameWriter(next: typeof carryRunless): void {
  carryRunless = next;
}

/** Whether a rename with no known run has somewhere to go. */
export function runlessRenameWriterReady(): boolean {
  return carryRunless !== undefined;
}

/**
 * The function a runtime's chat rename is reported through (C23b part 3, Security B3): the turn's
 * level and marks follow to the new id through a `chat_renamed` record on the chat's run. The space
 * decides whether the new id may take them and merges only stricter. A late rename still names the
 * run that ended last, so a stopped turn's marks are not left behind; with no known run it goes
 * straight to startup's writer ({@link setRunlessRenameWriter}). Reporting never throws.
 *
 * @param warn - Where a rename that cannot be sent is said.
 * @returns Report that a chat goes by a new id now.
 */
export function chatRenameReporter(warn: NoticeWarn): (from: string, to: string) => void {
  const report = runRecordProducer(CHAT_RENAMES, ['chat_renamed'], warn, undefined, {
    ended: true,
  });
  return (from, to) => {
    if (from === to) return;
    let run = false;
    const build = ({ runId, actor, at }: ChatRun & { at: number }): ComputerRecord => {
      run = true;
      return { kind: 'chat_renamed', actor, at, runId, fromChatId: from, toChatId: to };
    };
    // With no run, each new id is said once: a second rename is never lost behind the first's line.
    report(from, build, undefined, to);
    try {
      carryRunless?.(from, to, run);
    } catch (error) {
      warn('[record-producer] a rename with no run could not be carried', {
        producer: CHAT_RENAMES,
        error: failureText(error),
      });
    }
  };
}

/** How the space side leaves its ambient audit scope; none until its audit context loads. */
let exitAuditScope: (<T>(fn: () => T) => T) | undefined;

/**
 * Hand in how to leave the ambient audit scope (`record/audit/audit-context.ts`, as it loads).
 * A scope exists only once that module has loaded, so before then there is nothing to leave.
 *
 * @param exit - Runs a function outside the audit scope.
 */
export function setAuditScopeExit(exit: <T>(fn: () => T) => T): void {
  exitAuditScope = exit;
}

/**
 * Wrap a callback so each call runs outside the audit scope it was created in: the form for a
 * timer or loop this computer's code starts (`setInterval(outsideAuditScope(tick), ms)`), so its
 * later work is DorkOS's own and never the person's whose request started it. The space side
 * keeps the scope; this computer-side wrapper only asks it to step out, read at each call.
 *
 * @param fn - The callback.
 * @returns The same callback, detached from whatever scope it was created in.
 */
export function outsideAuditScope<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  return (...args: A) => (exitAuditScope ? exitAuditScope(() => fn(...args)) : fn(...args));
}
