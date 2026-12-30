/**
 * The space side's record writers (spec `computer-side-starts-alone` §5.5,
 * step C13): one writer per record kind, in a closed map, so a kind without a
 * writer does not compile and the boot check (R4) can ask whether every kind a
 * producer reports is taken.
 *
 * Every field of a record is a claim (security K3), and where it came from is
 * not one of them: `from` is built by server code only ({@link RecordFrom}).
 * A record is written only when, in this order:
 *
 * - it came from a source built here, and it parses;
 * - when it names a run: the run is this computer's, live (or `starting`, for
 *   the one notice a launch raises), and its actor is the run row's agent or
 *   runtime (and the run is the named chat's, if it names one). Another
 *   computer's outside-words mark is also taken once its run is over, and then
 *   only raises run marks (W17), and so is a tool call that boot made in it (W20);
 * - when it is background work from another computer: the run is live and that
 *   very boot's, its actor is the run's, and the run has registered fewer items
 *   than a background copy can name (W17);
 * - when it names a chat and no run: the chat is placed on this computer, and
 *   its actor is that chat's agent, or, for an account notice, its runtime
 *   when the chat's own session record names no agent, or cannot say and the
 *   record is this Mac's own (`agentless.ts`); a runtime's tool call with no
 *   run is kept, and who acted is the space's answer, never the claim
 *   (`runless.ts`);
 * - when it names neither: its actor is a runtime, never an agent, so it is
 *   attributed to the computer;
 * - when it renames a run's chat: the old id is that run's chat's and the new
 *   one is unknown or already the same chat's (`renamed.ts`);
 * - when it carries a chat to a new id: the new id is unknown or this
 *   computer's; and a payload that names an agent names the actor.
 *
 * An unknown run or chat, or a lookup that fails, refuses: nothing falls back
 * to a chat's live run, a folder's agent or a default. Recording never fails
 * a turn: a refusal or a writer that throws is logged, never raised. The one
 * exceptions are a required re-key, whose refusal must roll the re-key back, and
 * a required mark, whose refusal must keep the text from the turn.
 *
 * @module services/runs/records
 */
import {
  ComputerRecordSchema,
  type ComputerRecord,
  type ComputerRecordKind,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import { RULES_COPY_MAX_BACKGROUND_WORK } from '@dorkos/shared/wire/rules';
import { logger } from '../../../lib/logger.js';
import type { RunBackgroundWork } from '../run-background-work.js';
import type { RunStore } from '../run-store.js';
import type { TurnRun } from '../run-types.js';
import {
  writeActivity,
  writeConfigWrite,
  writeFullAction,
  writeMcpEvidence,
  writeToolUse,
} from './audit.js';
import {
  writeBeatNoted,
  writeChatRekeyed,
  writeChatRenamed,
  writeMark,
  writeMarkRefused,
  writeNotice,
  writeSeatFailed,
} from './chat.js';
import { writeProjectConfigSeen, writeRelayAction, writeRelayEvent } from './reports.js';
import { isOwnedBy, isOwnedByHost, isRemoteRunOwner } from '../wire-receipts/remote-owner.js';
import { agentlessRefusal } from './agentless.js';
import { renameRefusal } from './renamed.js';
import { writeChatCarriedOver } from './carry-over.js';
import { writeLaunchChange } from './launch.js';
import { runlessToolUse } from './runless.js';
import { addOutsiderMark, MarkNotKeptError } from '../turn-levels/run-marks.js';
import {
  writeHeldTurn,
  writeOwnFolderChanged,
  writePackageHooks,
  writeRecordsLost,
} from './setup-lines.js';
import { isLocalRecordFrom, isMintedRecordFrom, type RecordFrom } from './from.js';
import {
  portOf,
  recordPorts,
  RecordWriterNotReadyError,
  type RecordContext,
  type RecordPorts,
} from './ports.js';
export type { ToolCallPhase } from './ports.js';

// `mintLocalRecordFrom` is not re-exported: only the in-process sink mints it.
export type {
  /** @public Staged for W14 (DOR-5292, specs/space-computer-contract); see `from.ts`. */
  RecordFrom,
} from './from.js';
export { bindCarryOverRequest } from './carry-over.js';
export {
  /** @internal Exported for testing. */
  resetRecordPorts,
  RecordWriterNotReadyError,
  setRecordPorts,
  type RecordAgent,
  type RecordPorts,
} from './ports.js';

/** Writes each record a computer reports. */
export interface RecordWriters {
  /**
   * Write one record, when it holds.
   *
   * @param record - What the computer reported.
   * @param from - The computer it came from, as server code built it.
   * @returns Whether it was written.
   * @throws When `from` was not built here, a writer's port is not registered
   *   ({@link RecordWriterNotReadyError}), or a required re-key is refused.
   */
  write(record: ComputerRecord, from: RecordFrom): boolean;
  /**
   * Whether a kind has a writer.
   *
   * @param kind - A record kind.
   */
  takes(kind: ComputerRecordKind): boolean;
}

/** What the writers need. */
export interface RecordWriterDeps {
  /** The background work register, which parses and checks its own kind. */
  work: RunBackgroundWork;
  /** The run record, for the run or chat a record names. */
  store: RunStore;
}

type Writer<K extends ComputerRecordKind> = (
  record: ComputerRecordOf<K>,
  ports: RecordPorts,
  ctx: RecordContext
) => boolean;

/**
 * Every kind but background work, which its register parses and checks
 * itself, and those whose agent is stamped here, never checked ({@link StampedKind}).
 */
type CheckedKind = Exclude<ComputerRecordKind, 'background_work_registered' | StampedKind>;

/**
 * Kinds that name no actor to check: this side finds the agent itself and
 * always writes the line, so nothing here refuses one for a run or a chat.
 */
type StampedKind = 'turn_held' | 'own_folder_changed' | 'package_hooks' | 'records_lost';

/** The closed map: a new kind without a writer is a type error here. */
const WRITERS: { [K in CheckedKind]: Writer<K> } = {
  tool_use: writeToolUse,
  activity: writeActivity,
  full_action: writeFullAction,
  config_write: writeConfigWrite,
  mcp_sign_in_evidence: writeMcpEvidence,
  notice: writeNotice,
  mark_raised: writeMark,
  mark_refused: writeMarkRefused,
  seat_failed: writeSeatFailed,
  beat_noted: writeBeatNoted,
  chat_rekeyed: writeChatRekeyed,
  chat_renamed: writeChatRenamed,
  relay_event: writeRelayEvent,
  relay_action: writeRelayAction,
  chat_carried_over: writeChatCarriedOver,
  launch_change: writeLaunchChange,
  project_config_seen: writeProjectConfigSeen,
  held_turn: writeHeldTurn,
};

/** The kinds stamped here, closed like {@link WRITERS}. */
const STAMPED: { [K in StampedKind]: true } = {
  turn_held: true,
  own_folder_changed: true,
  package_hooks: true,
  records_lost: true,
};

/** Whether a record is one of the kinds stamped here. */
function isStamped(record: ComputerRecord): record is ComputerRecordOf<StampedKind> {
  return Object.hasOwn(STAMPED, record.kind);
}

/**
 * Kinds only this Mac's own sink may report: a seat failure names a folder on
 * the computer that saw it (S-E), and a config write keeps values for this
 * install's settings (S5). Their producers run on another computer only from
 * step W20, which brings what the space can read as that computer's; until
 * then each is refused, and the seat and config writers refuse it too.
 */
const LOCAL_ONLY: ReadonlySet<CheckedKind> = new Set(['seat_failed', 'config_write']);

/**
 * Why another computer's record may not be written, or `undefined` when its
 * kind may be (step W14). A tool use names its chat and is a runtime's tool
 * call: an audit row takes its actor from the ambient audit scope, which for
 * another computer's would be whoever's request is open here (M2), so it
 * stays this Mac's own. One with no run is kept, its actor the space's answer
 * (R1, `runless.ts`). Background work never comes here: it registers through
 * its own checks (`registerRemote`).
 */
function remoteRefusal(record: ComputerRecordOf<CheckedKind>): string | undefined {
  if (LOCAL_ONLY.has(record.kind)) return 'a record only this Mac may report';
  // A project config line is about a run of that computer's, checked like any run's (W14).
  if (record.kind === 'project_config_seen' && record.runId === undefined) {
    return 'a project config line with no run';
  }
  if (record.kind !== 'tool_use') return undefined;
  if (record.chatId === undefined) return 'a tool use with no chat';
  return record.entry.via === 'tool_call' ? undefined : 'an audit row only this Mac may report';
}

/** Whether the record is a runtime's tool call that names no run (R1). */
function isRunlessToolCall(
  record: ComputerRecordOf<CheckedKind>
): record is ComputerRecordOf<'tool_use'> {
  return (
    record.kind === 'tool_use' && record.runId === undefined && record.entry.via === 'tool_call'
  );
}

/** A carry's two ids, when the record is a re-key or a carried level. */
function carryOf(record: ComputerRecordOf<CheckedKind>): { from: string; to: string } | undefined {
  if (record.kind === 'chat_rekeyed' || record.kind === 'chat_renamed') {
    return { from: record.fromChatId, to: record.toChatId };
  }
  if (record.kind === 'mark_raised' && record.raised.mark === 'alias_level') {
    return { from: record.raised.fromChatId, to: record.raised.toChatId };
  }
  return undefined;
}

/**
 * Whether a record may be reported on a run that is still `starting`: a notice about the agent's
 * own folder rules, which the launch raises before the turn starts, another computer's project
 * config line, raised at thread start, or a Full launch's line, which the launch writes as it
 * loads what a launch below Full holds. The run must still be the reporting boot's own, and its
 * actor is still checked against the run row's own agent, or its runtime when the row has none.
 */
function reportsAtLaunch(record: ComputerRecordOf<CheckedKind>): boolean {
  // Codex's project config line fires at thread start, often while its run is still
  // `starting` (W14-6, Security's OK). The run must still be the reporting boot's own.
  if (record.kind === 'project_config_seen' || record.kind === 'full_action') return true;
  // A chat bound for another caller is recorded as its first turn starts (S7).
  if (record.kind === 'launch_change') return true;
  return (
    record.kind === 'notice' && record.notice.notificationKind === 'agent.folder_rules_too_long'
  );
}

/** Whether the record says a turn read words from outside, whichever way it read them. */
function raisesOutside(record: ComputerRecordOf<CheckedKind>): boolean {
  if (record.kind !== 'mark_raised') return false;
  const { mark } = record.raised;
  return (
    mark === 'outsider' ||
    mark === 'outside_text' ||
    mark === 'room_words' ||
    mark === 'cleared_read'
  );
}

/**
 * Whether another computer may still report this on a run of its boot's that is over: words from
 * outside, or a tool call, which waited there while the home was away and is a row, never a change
 * to the run.
 */
function comesLate(record: ComputerRecordOf<CheckedKind>, from: RecordFrom): boolean {
  return from.kind === 'computer' && (record.kind === 'tool_use' || raisesOutside(record));
}

/** Whether a run is over, its turn having begun. */
const isOver = (run: TurnRun): boolean => run.status === 'ended' || run.status === 'settled';

/**
 * Whether a run takes a record in any state, since work a turn left running calls tools after its
 * stream is over: a read's mark, which only adds and which the tool it guards must not run without,
 * and a refusal a mark caused or what happened to a held turn, which decide nothing. A held turn's
 * folders are made read-only while its run is still starting, too.
 */
function outlivesTheStream(record: ComputerRecordOf<CheckedKind>): boolean {
  if (record.kind === 'mark_refused' || record.kind === 'held_turn') return true;
  return record.kind === 'mark_raised' && READ_MARKS.has(record.raised.mark);
}

/**
 * Whether this Mac's own record only tells a person what happened: a refusal a mark caused. With no
 * live run it is kept on the chat's last ended run, an earlier boot's included, rather than lost.
 */
function onlySaysSo(record: ComputerRecord, from: RecordFrom): boolean {
  return from.kind === 'local' && record.kind === 'mark_refused';
}

/** The marks a read raises. */
const READ_MARKS: ReadonlySet<string> = new Set(['outsider', 'read_ended', 'cleared_read']);

/** Why the payload names something the actor is not, or `undefined` when it does not. */
function payloadRefusal(record: ComputerRecordOf<CheckedKind>): string | undefined {
  if (
    record.kind !== 'notice' ||
    record.notice.notificationKind !== 'agent.folder_rules_too_long'
  ) {
    return undefined;
  }
  const { actor } = record;
  return actor.kind === 'agent' && actor.agentId === record.notice.agentId
    ? undefined
    : 'a notice about an agent that is not the actor';
}

/**
 * Open the record writers.
 *
 * @param deps - The background work register and the run record.
 */
export function createRecordWriters(deps: RecordWriterDeps): RecordWriters {
  const { store } = deps;

  /** Whether the actor is the run's agent, or its runtime when the run records no agent. */
  function actsFor(record: ComputerRecord, run: TurnRun): boolean {
    const actor = record.actor;
    if (actor.kind === 'agent') return actor.agentId === run.agentId;
    return run.agentId === null && actor.runtime === run.runtime;
  }

  /**
   * The runs of a chat placed on the record's computer. This Mac's own sink
   * places every chat the run record knows here. Another computer's chat is
   * placed there only while its newest run is owned by one of that computer's
   * boots (`wire-receipts/remote-owner.ts`), and only that computer's runs
   * count; W15 adds the chat's binding behind the same read.
   */
  function placedRunsOf(chatId: string, from: RecordFrom): TurnRun[] {
    const runs = store.listForChat(chatId);
    if (from.kind === 'local') return runs;
    const owned = (run: TurnRun | undefined) => isOwnedByHost(run?.ownerEpoch ?? null, from.hostId);
    return owned(runs.at(-1)) ? runs.filter(owned) : [];
  }

  /** Whether the run is the record's computer's: this boot's, or the reporting boot's. */
  function ownsRun(run: TurnRun, from: RecordFrom): boolean {
    if (from.kind === 'local') return run.ownerEpoch === store.epoch;
    return isOwnedBy(run.ownerEpoch, from.hostId, from.bootId);
  }

  /** Whether a run of this Mac's, whichever boot's, is over. */
  function endedHere(run: TurnRun): boolean {
    return isOver(run) && !isRemoteRunOwner(run.ownerEpoch);
  }

  /** Why a chat may not take this record's actor, or `undefined` when it may. */
  function chatRefusal(
    record: ComputerRecord,
    chatId: string,
    from: RecordFrom
  ): string | undefined {
    const local = from.kind === 'local';
    const own = placedRunsOf(chatId, from);
    if (own.length === 0) return 'a chat not placed on this computer';
    if (record.actor.kind !== 'agent') {
      // Its runtime, only in an account notice for a chat with no agent (`agentless.ts`): no run
      // of it names one, and every run that started ran on the actor's runtime.
      const why = agentlessRefusal(record, recordPorts().chatAgent?.(chatId), local);
      if (why !== undefined) return why;
      const runtimes = new Set(own.map((run) => run.runtime).filter((r) => r !== null));
      return own.every((run) => run.agentId === null) &&
        runtimes.size === 1 &&
        runtimes.has(record.actor.runtime)
        ? undefined
        : 'no agent is known for the chat';
    }
    const agents = new Set(own.map((run) => run.agentId).filter((id) => id !== null));
    return agents.size === 1 && agents.has(record.actor.agentId)
      ? undefined
      : 'an actor that is not the chat’s agent';
  }

  /** Why a parsed record may not be written, or the run it was checked against. */
  function check(record: ComputerRecordOf<CheckedKind>, from: RecordFrom): string | RecordContext {
    const carry = carryOf(record);
    if (carry && record.chatId !== undefined && record.chatId !== carry.from) {
      return 'a carry from another chat';
    }
    // A re-key is the runtime's own rename, never an agent's act, whatever else it carries
    // (S-1). Its ids, their placement and whether it is required are decided by its writer
    // from the space's data (M3, `chat-rekey.ts`).
    if (record.kind === 'chat_rekeyed') {
      if (record.actor.kind !== 'runtime') return 'a re-key that names an agent';
      if (record.runId === undefined) return {};
    }
    if (record.kind === 'chat_renamed') {
      // Its run may have ended by the time a late rename arrives: its chat keeps its marks still.
      const run = store.get(record.runId);
      if (!run || !ownsRun(run, from)) return 'no such run on this computer';
      if (!actsFor(record, run)) return 'an actor that is not the run’s';
      const known = recordPorts().chatKnown;
      return renameRefusal(store, run, record, (id) => known?.(id) ?? true) ?? { run };
    }
    const chatId = carry?.from ?? record.chatId;
    let run: TurnRun | undefined;
    if (record.runId !== undefined) {
      run = store.get(record.runId);
      // A live run another process or another computer holds is not this source's to report on.
      const mine = run && (ownsRun(run, from) || (onlySaysSo(record, from) && endedHere(run)));
      if (!run || !mine) return 'no such run on this computer';
      const live = run.status === 'started' || run.status === 'running';
      const late = isOver(run) && comesLate(record, from);
      if (
        !live &&
        !late &&
        !(run.status === 'starting' && reportsAtLaunch(record)) &&
        !outlivesTheStream(record)
      ) {
        return 'a run that is not live';
      }
      if (!actsFor(record, run)) return 'an actor that is not the run’s';
      const runId = run.id;
      if (chatId !== undefined && !store.listForChat(chatId).some((r) => r.id === runId)) {
        return 'a run of another chat';
      }
    } else if (chatId !== undefined && isRunlessToolCall(record)) {
      // No live run (R1): kept, its actor the space's answer from the chat's runs here.
      const own = placedRunsOf(chatId, from);
      if (own.length === 0) return 'a chat not placed on this computer';
      return { runless: runlessToolUse(record, own) };
    } else if (chatId !== undefined) {
      const why = chatRefusal(record, chatId, from);
      if (why !== undefined) return why;
    } else if (record.actor.kind === 'agent') {
      return 'an agent named with no run or chat';
    }
    // A carried level's new id is unknown to the space or placed here: the `carryLevel` port
    // decides that from the space's own data for another computer's carry (M3).
    return payloadRefusal(record) ?? (run ? { run } : {});
  }

  /**
   * The run whose row keeps another computer's outside-words mark (W17): the one
   * it names, or for one that names only its chat, the chat's live run there.
   */
  function markedRun(
    record: ComputerRecordOf<CheckedKind>,
    from: RecordFrom,
    run: TurnRun | undefined
  ): TurnRun | undefined {
    if (from.kind !== 'computer' || !raisesOutside(record)) return undefined;
    const live = run ?? (record.chatId === undefined ? undefined : store.liveRunOf(record.chatId));
    return live && ownsRun(live, from) ? live : undefined;
  }

  /** Why another computer's item may not register, or `undefined` when it may. */
  function remoteWorkRefusal(
    record: ComputerRecordOf<'background_work_registered'>,
    from: RecordFrom
  ): string | undefined {
    const run = store.get(record.runId);
    if (!run || !ownsRun(run, from)) return 'no such run on this computer';
    if (run.status !== 'started' && run.status !== 'running') return 'a run that is not live';
    if (!actsFor(record, run)) return 'an actor that is not the run’s';
    // What one background copy can name.
    return deps.work.itemsOf(run.id).length < RULES_COPY_MAX_BACKGROUND_WORK
      ? undefined
      : 'more background work than one run may register';
  }

  /** Register another computer's item, checked in the transaction that inserts it (W17, G13). */
  function registerRemote(raw: ComputerRecord, from: RecordFrom): boolean {
    const parsed = ComputerRecordSchema.safeParse(raw);
    const record = parsed.success ? parsed.data : undefined;
    if (record?.kind !== 'background_work_registered') {
      logger.warn('[runs] a record was refused', {
        kind: 'background_work_registered',
        why: 'a record that does not parse',
      });
      return false;
    }
    return store.transaction(() => {
      const why = remoteWorkRefusal(record, from);
      if (why === undefined) return deps.work.register(record);
      logger.warn('[runs] a record was refused', { kind: record.kind, runId: record.runId, why });
      return false;
    });
  }

  /**
   * Another computer's held trigger (W19; Security condition 9). The record
   * names no agent: it is stamped from this side's own run of that chat on
   * the reporting computer (the run it names, else the chat's newest), and
   * written as unknown otherwise. This Mac's own held turns never come here.
   */
  function writeTurnHeld(
    record: ComputerRecordOf<'turn_held'>,
    from: Extract<RecordFrom, { kind: 'computer' }>
  ): boolean {
    const own = placedRunsOf(record.chatId, from);
    const run = record.runId === undefined ? own.at(-1) : own.find((r) => r.id === record.runId);
    const held = {
      via: record.via,
      sessionId: record.chatId,
      runtime: record.actor.runtime,
      ...(run ? { runId: run.id } : {}),
    };
    portOf(recordPorts(), 'turnHeld', record.kind)(held, run?.agentId ?? undefined, from.hostId);
    return true;
  }

  /** Write a record whose agent this side stamps, for another computer; this Mac's own never come here. */
  function writeStamped(record: ComputerRecordOf<StampedKind>, from: RecordFrom): boolean {
    if (from.kind !== 'computer') return false;
    if (record.kind === 'turn_held') return writeTurnHeld(record, from);
    if (record.kind === 'package_hooks') {
      return writePackageHooks(record, recordPorts(), from.hostId);
    }
    if (record.kind === 'records_lost') return writeRecordsLost(record, recordPorts(), from.hostId);
    return writeOwnFolderChanged(record, recordPorts(), from.hostId, (chatId) =>
      placedRunsOf(chatId, from).map((run) => run.agentId)
    );
  }

  function write(raw: ComputerRecord, from: RecordFrom): boolean {
    if (!isMintedRecordFrom(from))
      throw new Error('A record’s source must be built by the server.');
    if (raw?.kind === 'background_work_registered') {
      return from.kind === 'local' ? deps.work.register(raw) : registerRemote(raw, from);
    }
    const kind = typeof raw?.kind === 'string' ? raw.kind.slice(0, 64) : undefined;
    // Read before the parse, so a required record that does not parse is refused loudly too.
    const required =
      (raw?.kind === 'chat_rekeyed' || raw?.kind === 'mark_raised') && raw.required === true;
    const named = raw?.kind === 'mark_raised' ? 'mark' : 're-key';
    const parsed = ComputerRecordSchema.safeParse(raw);
    if (!parsed.success) {
      logger.warn('[runs] a record was refused', { kind, why: 'a record that does not parse' });
      if (required)
        throw new Error(`A required ${named} was refused: a record that does not parse.`);
      return false;
    }
    if (isStamped(parsed.data)) return writeStamped(parsed.data, from);
    const record = parsed.data as ComputerRecordOf<CheckedKind>;
    // This Mac's own sink, by identity (S11): what lets a local-only branch apply.
    const local = isLocalRecordFrom(from);
    let checked: string | RecordContext;
    try {
      checked = (!local && remoteRefusal(record)) || check(record, from);
    } catch {
      checked = 'a lookup that failed';
    }
    if (typeof checked === 'string') {
      const why = checked;
      logger.warn('[runs] a record was refused', { kind, runId: record.runId, why });
      if (required) throw new Error(`A required ${named} was refused: ${why}.`);
      return false;
    }
    const writer = WRITERS[record.kind] as Writer<CheckedKind>;
    const reportedBy =
      from.kind === 'computer' ? { via: 'computer' as const, hostId: from.hostId } : undefined;
    try {
      // Kept on the row as well as in this process: a turn that follows reads it there.
      const marked = markedRun(record, from, checked.run);
      const newly = marked ? addOutsiderMark(store, marked.id) : [];
      if (marked && isOver(marked) && from.kind === 'computer') {
        // Late, it raises run marks and nothing else: this process's notes are of the turn now.
        if (newly.length > 0) portOf(recordPorts(), 'lateMark', record.kind)(marked, from.hostId);
        return true;
      }
      const written = writer(record, recordPorts(), {
        ...checked,
        local,
        ...(reportedBy ? { reportedBy } : {}),
      });
      if (!written) {
        const why = 'its agent or chat is not known';
        logger.warn('[runs] a record was refused', { kind, why });
        if (required && named === 'mark') throw new Error(`A required mark was refused: ${why}.`);
      }
      return written;
    } catch (error) {
      // A missing port fails loudly, to the producer's wrapper; so does a required re-key, and a
      // mark that was not kept.
      if (
        required ||
        error instanceof RecordWriterNotReadyError ||
        error instanceof MarkNotKeptError
      )
        throw error;
      logger.warn('[runs] a record could not be written', {
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  return {
    write,
    takes: (kind) =>
      kind === 'background_work_registered' ||
      Object.hasOwn(STAMPED, kind) ||
      Object.hasOwn(WRITERS, kind),
  };
}
