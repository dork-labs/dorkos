/**
 * Who started a chat and when you last touched it, as the space side keeps
 * them (`session_started_by`, `session_touches`). The stores live on the space
 * side (`services/conversations/chat-origin/`); these are their shapes and one
 * pure helper, so the computer side's overlays import no space code (spec
 * `computer-side-starts-alone` §6, step C13).
 *
 * @module shared/chat-origin
 */

/** One stored start. */
export interface StartedByRecord {
  /** The started chat. */
  sessionId: string;
  /** An extension started it, or another chat did. */
  kind: 'extension' | 'chat';
  /** The extension that started it, for `kind = 'extension'`. */
  extensionId: string | null;
  /** The chat that started it, for `kind = 'chat'`. */
  startedBySessionId: string | null;
  /** The extension at the root of the chain, or null when none. */
  originExtensionId: string | null;
  /** Why it was started, or null. */
  reason: string | null;
  /** A move of a started chat to another account: outside the hourly count. */
  carried: boolean;
  /**
   * The permission mode a chat's start was granted, or null (an extension's
   * start, or a row from before the level was recorded).
   */
  permissionMode: string | null;
  /** The starting chat's live mode when it started this one, or null. */
  starterPermissionMode: string | null;
  /**
   * Whether the grant was the starter's level exactly, compared by declared
   * level rather than id; null where the levels are.
   */
  permissionSameAsStarter: boolean | null;
  /**
   * Whether a chat's start reports back to the chat that started it (spec
   * `spin-off-chats` §5). True unless `session_start` was told not to.
   */
  reportBack: boolean;
  /**
   * The scheduled thing behind the starting chat when it started this one
   * (`run`, `heartbeat`), or null (DOR-3703, ME). Read by
   * `agent-mode-run-origin.ts`, which takes any other value as a run.
   */
  scheduledOrigin: string | null;
  /**
   * The words a start asked of the new chat, kept until its turn has them,
   * then cleared (spec `turns-survive-restarts` §3.2, DOR-5232): what a
   * restart in between hands over again. Null otherwise.
   */
  prompt: string | null;
  /** The title a start asked for, kept until the chat took it. Null otherwise. */
  title: string | null;
  /** When it was started (ISO 8601). */
  createdAt: string;
}

/** The fields a writer may leave out of a start. */
type DefaultedField =
  | 'carried'
  | 'permissionMode'
  | 'starterPermissionMode'
  | 'permissionSameAsStarter'
  | 'reportBack'
  | 'scheduledOrigin'
  | 'prompt'
  | 'title';

/**
 * A start as a writer hands it in: `carried` defaults to false, the
 * permission levels and the scheduled origin to null, and `reportBack` to true.
 */
export type StartedByInsert = Omit<StartedByRecord, DefaultedField> &
  Partial<Pick<StartedByRecord, DefaultedField>>;

/** What the touch store knows about one chat; either time may be missing. */
export interface SessionTouch {
  /** When you last opened it on the chat page (ISO 8601), or null. */
  openedAt: string | null;
  /** When you last wrote in it from the app (ISO 8601), or null. */
  wroteAt: string | null;
}

/** Reads the stored starts of these chats, by id; chats nobody started are absent. */
export type ResolveStartedBy = (sessionIds: string[]) => Map<string, StartedByRecord>;

/**
 * The later of two ISO times, by instant rather than by string, so a time
 * written with an offset still compares correctly against one written in UTC.
 * A missing or unreadable side loses.
 *
 * @param a - One time, or null.
 * @param b - The other, or null.
 */
export function laterIso(
  a: string | null | undefined,
  b: string | null | undefined
): string | null {
  const at = a ? Date.parse(a) : Number.NaN;
  const bt = b ? Date.parse(b) : Number.NaN;
  if (Number.isNaN(at)) return Number.isNaN(bt) ? null : (b ?? null);
  if (Number.isNaN(bt)) return a ?? null;
  return bt > at ? b! : a!;
}
