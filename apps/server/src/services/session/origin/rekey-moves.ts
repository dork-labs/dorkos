/**
 * What rides along with a session's rekey that is not the computer's own: the
 * space side's rows (who started the chat, when it was touched, a task run's
 * or a beat's chat). The computer reports one `chat_rekeyed` record, and the
 * space side moves its own rows (spec `computer-side-starts-alone` §5.5, step
 * C13). Each other ride-along move is isolated so its failure costs only what
 * it moves.
 *
 * @module services/session/origin/rekey-moves
 */
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';
import { recordProducer } from '../../core/record-producer/record-producer.js';

const report = recordProducer('chat-rekey', ['chat_rekeyed']);

/**
 * Settles the re-keys a required rekey's transaction joined: heard on commit, dropped on
 * rollback. Each names the connection whose transaction it was, so only the re-keys that
 * transaction joined settle (security S-2).
 */
export interface ChatRekeySettled {
  /**
   * The rekey's transaction committed.
   *
   * @param connection - The database connection the transaction ran on.
   */
  committed(connection: object): void;
  /**
   * The rekey's transaction rolled back.
   *
   * @param connection - The database connection the transaction ran on.
   */
  abandoned(connection: object): void;
}

/**
 * The space side's settle, registered at boot. Mac-only: it exists because a
 * required rekey's record joins this computer's own SQLite transaction, which
 * no wire record can.
 */
let rekeySettled: ChatRekeySettled | undefined;

/**
 * Register (or clear) how a required rekey's space-side moves settle.
 *
 * @param settled - The settle, or `undefined` to clear it.
 */
export function setChatRekeySettled(settled: ChatRekeySettled | undefined): void {
  rekeySettled = settled;
}

/** The registered settle, or `undefined` before boot. */
export function chatRekeySettled(): ChatRekeySettled | undefined {
  return rekeySettled;
}

/** A rekey's record: the runtime renaming its own chat is the actor. */
function rekeyed(fromId: string, toId: string, runtime: string, required: boolean): ComputerRecord {
  return {
    kind: 'chat_rekeyed',
    actor: { kind: 'runtime', runtime },
    at: Date.now(),
    fromChatId: fromId,
    toChatId: toId,
    required,
  };
}

/**
 * Report a plain rekey: the space side moves its rows in one transaction of
 * its own. Recording is never worth the rename: a refusal or a missing sink is
 * logged, never raised.
 *
 * @param fromId - The id the chat was known by.
 * @param toId - Its canonical id.
 * @param runtime - The runtime that renamed it.
 */
export function reportChatRekey(fromId: string, toId: string, runtime: string): void {
  try {
    report(rekeyed(fromId, toId, runtime, false));
  } catch (error) {
    logger.warn('[RuntimeRegistry] could not move a chat’s space rows', {
      producer: 'chat-rekey',
      kind: 'chat_rekeyed',
      fromId,
      toId,
      err: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Report a required rekey from inside its own transaction. Never wrapped: a
 * missing sink, a missing writer or a refusal throws, so the rekey fails whole
 * and never goes on without the space's checks (security S3).
 *
 * @param fromId - The id the chat was known by.
 * @param toId - Its canonical id.
 * @param runtime - The runtime the required launch runs on.
 * @throws Whatever the sink throws.
 */
export function reportRequiredChatRekey(fromId: string, toId: string, runtime: string): void {
  report(rekeyed(fromId, toId, runtime, true));
}

/**
 * One move that rides along with a session's rekey, isolated so its failure
 * costs only what it moves, never the settings row (logged, as each always was).
 *
 * @param what - What moves, for the log line.
 * @param fromId - The id the session was known by.
 * @param toId - Its canonical id.
 * @param move - The move.
 */
export function moveAlongside(what: string, fromId: string, toId: string, move: () => void): void {
  try {
    move();
  } catch (err) {
    logger.warn(`[RuntimeRegistry] could not move ${what}`, {
      fromId,
      toId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
