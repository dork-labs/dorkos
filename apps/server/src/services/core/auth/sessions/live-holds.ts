/**
 * What each credential holds open, by the credential's id: the bookkeeping
 * under `./live-connections.ts` (a sign-in, by its session id) and
 * `../programs/live-program-connections.ts` (a program, by its key's id).
 *
 * In memory: a restart closes every stream anyway. A close never throws out of
 * here.
 *
 * @module services/core/auth/sessions/live-holds
 */
import { logger } from '../../../../lib/logger.js';

/**
 * What a registration is: a `stream` (an event stream, a socket, a streamed
 * response), which a client reopens when it drops, or a `terminal`, which
 * holds a shell and its work.
 */
export type LiveConnectionKind = 'stream' | 'terminal';

/**
 * Why a live thing is closed: its credential `ended`, or what the credential
 * may do `changed`, so a client may connect again and be checked afresh.
 */
export type LiveCloseReason = 'ended' | 'changed';

/** One live thing a credential holds open. */
export interface LiveHold {
  /** The account the credential belongs to, for the log. */
  readonly userId: string;
  /** What it is. */
  readonly kind: LiveConnectionKind;
  /** Ends it. Called at most once. */
  readonly close: (reason: LiveCloseReason) => void;
}

/** The live things of one kind of credential. */
export class LiveHolds<Hold extends LiveHold = LiveHold> {
  /** Live things per credential id, oldest first. */
  private readonly byId = new Map<string, Map<symbol, Hold>>();

  /**
   * Start with nothing registered.
   *
   * @param max - Most live things one credential may hold; the oldest stream closes past it.
   */
  constructor(private readonly max: number) {}

  /**
   * Register one live thing.
   *
   * Past the limit, the oldest stream closes to make room (the new one, when
   * it is the only stream). A terminal is never closed for room: when only
   * terminals are left, the bound is let go, since the terminal manager caps
   * them already.
   *
   * @param id - The credential's id (never the credential itself).
   * @param hold - What it holds open.
   * @returns Unregister, for when it ends by itself. Safe to call twice.
   */
  register(id: string, hold: Hold): () => void {
    const key = Symbol(id);
    let holds = this.byId.get(id);
    if (!holds) {
      holds = new Map();
      this.byId.set(id, holds);
    }
    holds.set(key, hold);
    if (holds.size > this.max) {
      const oldestStream = [...holds].find(([, one]) => one.kind === 'stream');
      if (oldestStream) {
        holds.delete(oldestStream[0]);
        runClose(oldestStream[1], id, 'ended');
      }
    }
    return () => {
      const current = this.byId.get(id);
      if (!current?.delete(key)) return;
      if (current.size === 0) this.byId.delete(id);
    };
  }

  /**
   * Close everything one credential holds open.
   *
   * @param id - The credential's id.
   * @param reason - Why; see {@link LiveCloseReason}.
   * @returns How many were closed.
   */
  closeAll(id: string, reason: LiveCloseReason): number {
    const holds = this.byId.get(id);
    if (!holds) return 0;
    this.byId.delete(id);
    for (const hold of holds.values()) runClose(hold, id, reason);
    return holds.size;
  }

  /**
   * Close what one credential holds open that matches, and leave the rest.
   *
   * @param id - The credential's id.
   * @param matches - Which to close.
   * @param reason - Why; see {@link LiveCloseReason}.
   * @returns How many were closed.
   */
  closeWhere(id: string, matches: (hold: Hold) => boolean, reason: LiveCloseReason): number {
    const holds = this.byId.get(id);
    if (!holds) return 0;
    const closing = [...holds].filter(([, hold]) => matches(hold));
    for (const [key] of closing) holds.delete(key);
    if (holds.size === 0) this.byId.delete(id);
    for (const [, hold] of closing) runClose(hold, id, reason);
    return closing.length;
  }

  /** The credentials that hold something open now. */
  ids(): string[] {
    return [...this.byId.keys()];
  }

  /**
   * Whether any live thing of one credential matches.
   *
   * @param id - The credential's id.
   * @param matches - The question.
   */
  some(id: string, matches: (hold: Hold) => boolean): boolean {
    return [...(this.byId.get(id)?.values() ?? [])].some(matches);
  }

  /** Forget every registration, closing nothing. */
  clear(): void {
    this.byId.clear();
  }
}

/** Run one close, never letting it throw. */
function runClose(hold: LiveHold, id: string, reason: LiveCloseReason): void {
  try {
    hold.close(reason);
  } catch (error) {
    logger.warn('[Auth] Closing a live connection failed', {
      id,
      userId: hold.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
