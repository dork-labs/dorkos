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
 *   runtime (and the run is the named chat's, if it names one);
 * - when it names a chat and no run: the chat is placed on this computer, and
 *   its actor is that chat's agent, or, for an account notice, its runtime
 *   when the chat's own session record positively names no agent;
 * - when it names neither: its actor is a runtime, never an agent, so it is
 *   attributed to the computer;
 * - when it carries a chat to a new id: the new id is unknown or this
 *   computer's; and a payload that names an agent names the actor.
 *
 * An unknown run or chat, or a lookup that fails, refuses: nothing falls back
 * to a chat's live run, a folder's agent or a default. Recording never fails
 * a turn: a refusal or a writer that throws is logged, never raised. The one
 * exception is a required re-key, whose refusal must roll the re-key back.
 *
 * @module services/runs/records
 */
import {
  ComputerRecordSchema,
  type ComputerRecord,
  type ComputerRecordKind,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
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
  writeMark,
  writeNotice,
  writeSeatFailed,
} from './chat.js';
import { isLocalRecordFrom, isMintedRecordFrom, type RecordFrom } from './from.js';
import {
  recordPorts,
  RecordWriterNotReadyError,
  type RecordContext,
  type RecordPorts,
} from './ports.js';

// `mintLocalRecordFrom` is not re-exported: only the in-process sink mints it.
export type { RecordFrom } from './from.js';
export {
  RecordWriterNotReadyError,
  resetRecordPorts,
  setRecordPorts,
  type RecordAgent,
  type RecordContext,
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

/** Every kind but background work, which its register parses and checks itself. */
type CheckedKind = Exclude<ComputerRecordKind, 'background_work_registered'>;

/** The closed map: a new kind without a writer is a type error here. */
const WRITERS: { [K in CheckedKind]: Writer<K> } = {
  tool_use: writeToolUse,
  activity: writeActivity,
  full_action: writeFullAction,
  config_write: writeConfigWrite,
  mcp_sign_in_evidence: writeMcpEvidence,
  notice: writeNotice,
  mark_raised: writeMark,
  seat_failed: writeSeatFailed,
  beat_noted: writeBeatNoted,
  chat_rekeyed: writeChatRekeyed,
};

/**
 * Kinds only this Mac's own sink may report: a seat failure names a folder on
 * the computer that saw it (S-E), and a config write keeps values for this
 * install's settings (S5). Another computer's will carry what the space can
 * read as that computer's (W14); until then each is refused. Their writers
 * refuse it too.
 */
const LOCAL_ONLY: ReadonlySet<CheckedKind> = new Set(['seat_failed', 'config_write']);

/** Whether a record is one of the two account notices an agentless chat's runtime raises. */
function isAccountNotice(record: ComputerRecord): boolean {
  return (
    record.kind === 'notice' &&
    (record.notice.notificationKind === 'account.limited' ||
      record.notice.notificationKind === 'account.reset')
  );
}

/** A carry's two ids, when the record is a re-key or a carried level. */
function carryOf(record: ComputerRecordOf<CheckedKind>): { from: string; to: string } | undefined {
  if (record.kind === 'chat_rekeyed') return { from: record.fromChatId, to: record.toChatId };
  if (record.kind === 'mark_raised' && record.raised.mark === 'alias_level') {
    return { from: record.raised.fromChatId, to: record.raised.toChatId };
  }
  return undefined;
}

/**
 * Whether a record may be reported on a run that is still `starting`: only a notice about the
 * agent's own folder rules, which the launch raises before the turn starts. Its actor is still
 * checked against the run row's own agent, or its runtime when the row has no agent.
 */
function reportsAtLaunch(record: ComputerRecordOf<CheckedKind>): boolean {
  return (
    record.kind === 'notice' && record.notice.notificationKind === 'agent.folder_rules_too_long'
  );
}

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
   * The runs of a chat placed on the record's computer. Until W14 the only
   * source is this computer, so every chat the run record knows is placed here;
   * a remote source will check the space's own placement of the chat.
   */
  function placedRunsOf(chatId: string): TurnRun[] {
    return store.listForChat(chatId);
  }

  /** Why a chat may not take this record's actor, or `undefined` when it may. */
  function chatRefusal(record: ComputerRecord, chatId: string): string | undefined {
    const own = placedRunsOf(chatId);
    if (own.length === 0) return 'a chat not placed on this computer';
    if (record.actor.kind !== 'agent') {
      // Its runtime, only for an account notice and only when the chat has no agent as a
      // positive fact (C11 K5; Security S-A, S-B on C13-3): its session record names none and it
      // runs in no agent's folder, no run of it names one, and every run that started ran on the
      // actor's runtime. A run that recorded no agent is not that fact: its lookup may have failed.
      if (!isAccountNotice(record)) return 'a runtime acting for a chat';
      if (recordPorts().chatAgent?.(chatId) !== 'none') return 'no agent is known for the chat';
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
  function check(record: ComputerRecordOf<CheckedKind>): string | RecordContext {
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
    const chatId = carry?.from ?? record.chatId;
    let run: TurnRun | undefined;
    if (record.runId !== undefined) {
      run = store.get(record.runId);
      // A live run another process holds is not this one's to report on.
      if (!run || run.ownerEpoch !== store.epoch) return 'no such run on this computer';
      const live = run.status === 'started' || run.status === 'running';
      if (!live && !(run.status === 'starting' && reportsAtLaunch(record))) {
        return 'a run that is not live';
      }
      if (!actsFor(record, run)) return 'an actor that is not the run’s';
      const runId = run.id;
      if (chatId !== undefined && !store.listForChat(chatId).some((r) => r.id === runId)) {
        return 'a run of another chat';
      }
    } else if (chatId !== undefined) {
      const why = chatRefusal(record, chatId);
      if (why !== undefined) return why;
    } else if (record.actor.kind === 'agent') {
      return 'an agent named with no run or chat';
    }
    // A carried level's new id is unknown to the space or placed here: the `carryLevel` port
    // decides that from the space's own data for another computer's carry (M3).
    return payloadRefusal(record) ?? (run ? { run } : {});
  }

  function write(raw: ComputerRecord, from: RecordFrom): boolean {
    if (!isMintedRecordFrom(from))
      throw new Error('A record’s source must be built by the server.');
    if (raw?.kind === 'background_work_registered') return deps.work.register(raw);
    const kind = typeof raw?.kind === 'string' ? raw.kind.slice(0, 64) : undefined;
    // Read before the parse, so a required re-key that does not parse is refused loudly too.
    const required = raw?.kind === 'chat_rekeyed' && raw.required === true;
    const parsed = ComputerRecordSchema.safeParse(raw);
    if (!parsed.success) {
      logger.warn('[runs] a record was refused', { kind, why: 'a record that does not parse' });
      if (required) throw new Error('A required re-key was refused: a record that does not parse.');
      return false;
    }
    const record = parsed.data as ComputerRecordOf<CheckedKind>;
    let checked: string | RecordContext;
    try {
      checked = check(record);
    } catch {
      checked = 'a lookup that failed';
    }
    if (typeof checked === 'string') {
      const why = checked;
      logger.warn('[runs] a record was refused', { kind, runId: record.runId, why });
      if (required) throw new Error(`A required re-key was refused: ${why}.`);
      return false;
    }
    const local = isLocalRecordFrom(from);
    if (!local && LOCAL_ONLY.has(record.kind)) {
      logger.warn('[runs] a record was refused', {
        kind,
        why: 'a record only this Mac may report',
      });
      return false;
    }
    const writer = WRITERS[record.kind] as Writer<CheckedKind>;
    try {
      const written = writer(record, recordPorts(), { ...checked, local });
      if (!written) {
        logger.warn('[runs] a record was refused', { kind, why: 'its agent or chat is not known' });
      }
      return written;
    } catch (error) {
      // A missing port fails loudly, to the producer's wrapper; so does a required re-key.
      if (required || error instanceof RecordWriterNotReadyError) throw error;
      logger.warn('[runs] a record could not be written', {
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  return {
    write,
    takes: (kind) => kind === 'background_work_registered' || Object.hasOwn(WRITERS, kind),
  };
}
