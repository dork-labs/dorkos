/**
 * The `watches` gatherer (spec `one-wake-and-watchers` §10.4 gap 4, O13, P37):
 * a fire for a watch one of the agent's beat chats holds starts no turn. It is
 * kept for the agent's next beat, and this gatherer is how that beat reads it.
 *
 * Security's ruled exception to "strangers never shape a beat" (`addressed.ts`):
 * the agent asked for the watch itself, so what it reports is the agent's own
 * business, read under the outside mark.
 *
 * - **DorkOS's words only where triage looks.** The key, the summary and the
 *   signal never carry the app's text, label or event id, so model triage and
 *   the beat record read none of it. The fire's words ride only in
 *   {@link Change.body}, already fenced by the watch's own nonce, for the prompt.
 * - **Marked.** Every item carries the outside mark, so the beat that reads it
 *   runs as a marked turn (`beat-cycle.ts`).
 * - **Read once.** A fire stays kept until a beat's turn that carries it has
 *   started ({@link readWatchItems}); a quiet, busy, refused or skipped beat
 *   leaves it for the next one.
 * - **Still kept when the turn starts.** A beat may wait long for a launch
 *   slot; its prompt is built again then, without any fire a person's Stop or
 *   its app's end dropped meanwhile ({@link stillCarried}).
 * - **Always on.** `resolveHeartbeatSettings` adds `watches` to every watch
 *   list, so a `HEARTBEAT.md` that leaves it out cannot let kept fires pile up.
 *
 * @module services/heartbeats/gatherers/watch-items
 */
import type { Change, GatherContext, Gatherer } from './types.js';

/** The most kept fires one beat reads; the store keeps at most this many per agent. */
const WATCH_ITEMS_PER_BEAT = 20;

/** What a kept fire's ref kind is, so the read after launch finds the beat's items. */
const WAKE_FIRE_REF = 'wake-fire';

/** A kept fire as the beat reads it. */
interface KeptWatchItem {
  /** The fire's id. */
  id: string;
  /** The fire's words as the agent reads them, already fenced with the watch's nonce. */
  content: string;
  /** When it fired (ISO 8601). */
  firedAt: string;
}

/** The run record's kept fires, as the heartbeats read them (`WakeStore`, wired at startup). */
export interface WatchItemsPort {
  /** The kept fires of the watches these chats hold, oldest first, at most `limit`. */
  keptForBeat(chatKeys: readonly string[], limit: number): KeptWatchItem[];
  /** Mark one kept fire read by a beat's run; false when it was no longer kept. */
  readKeptFire(fireId: string, runId: string): boolean;
  /** Which of these fires are still kept, with their mini app on, as the beat's turn starts. */
  stillKept(fireIds: readonly string[]): ReadonlySet<string>;
}

/**
 * Build the gatherer.
 *
 * @param port - The run record's kept fires; `undefined` before startup installs it.
 */
export function createWatchItemsGatherer(port: () => WatchItemsPort | undefined): Gatherer {
  return async (ctx: GatherContext): Promise<Change[]> => {
    const chats = [...ctx.ownBeatSessions];
    return (port()?.keptForBeat(chats, WATCH_ITEMS_PER_BEAT) ?? []).map((item) => ({
      gatherer: 'watches',
      key: `${WAKE_FIRE_REF}:${item.id}`,
      summary: 'A watch you asked for fired.',
      at: item.firedAt,
      ref: { kind: WAKE_FIRE_REF, id: item.id },
      signal: 'watch-fired',
      marks: { outsider: true },
      body: item.content,
    }));
  };
}

/**
 * The changes a beat's prompt may still carry as its turn starts: a watch item
 * a person stopped, or whose app went off, while the beat waited for a launch
 * slot is left out, so its words never reach the turn. `undefined` when the
 * changes carry no watch item, so there is nothing to look at again.
 *
 * @param changes - What the beat gathered.
 * @param stillKept - The run record's check (`WatchItemsPort.stillKept`).
 */
export function stillCarried(
  changes: readonly Change[],
  stillKept: (fireIds: readonly string[]) => ReadonlySet<string>
): (() => Change[]) | undefined {
  const fireIds = changes.flatMap((c) => (c.ref?.kind === WAKE_FIRE_REF ? [c.ref.id] : []));
  if (fireIds.length === 0) return undefined;
  return () => {
    const kept = stillKept(fireIds);
    return changes.filter((c) => c.ref?.kind !== WAKE_FIRE_REF || kept.has(c.ref.id));
  };
}

/**
 * Mark every kept fire a started beat turn carried as read by that turn's run,
 * so the next beat does not see it again.
 *
 * @param changes - What the beat's prompt carried.
 * @param runId - The beat turn's run id.
 * @param read - The run record's read (`WatchItemsPort.readKeptFire`).
 */
export function readWatchItems(
  changes: readonly Change[],
  runId: string,
  read: (fireId: string, runId: string) => boolean
): void {
  for (const change of changes) {
    if (change.ref?.kind === WAKE_FIRE_REF) read(change.ref.id, runId);
  }
}
