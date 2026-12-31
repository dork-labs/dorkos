/**
 * Add an outsider mark to a run's stored marks (spec `space-computer-contract`
 * §5.3, step W12, DOR-5291).
 *
 * A computer reports the outsider mark on a tool call (`tools.call.marks`). The
 * home only ever adds it: the run's stored marks gain `outsider: true` and keep
 * every other key, and nothing here can take a mark away. It is the column the
 * run's freeze reads as its starting marks (`run-queries.ts`), so a mark a
 * computer reported reaches the run's frozen marks and survives a restart of
 * the home.
 *
 * @module services/runs/turn-levels/run-marks
 */
import { maybeSent } from '../remote-runs/run-bounds.js';
import type { RunStore, TurnRun } from '../run-store.js';

/** The run store's query facet that keeps a run's marks. */
type RunMarks = Pick<RunStore, 'frozen'>;

/** What raising a run's mark reads: its chat's runs beside its marks. */
type ChatRunMarks = RunMarks & Pick<RunStore, 'get' | 'listForChat' | 'transaction'>;

/**
 * A mark that could not be kept: nothing of it is written, and whoever reported
 * it is never told it was taken, so a computer sends it again.
 */
export class MarkNotKeptError extends Error {
  /** Say nothing was kept. */
  constructor() {
    super('That mark could not be saved. Send it again later.');
    this.name = 'MarkNotKeptError';
  }
}

/**
 * Add the outsider mark to a run's marks, through the run store. A run already
 * marked, or one that does not exist, is left as it is.
 *
 * Every turn a runtime opened by itself later in the same chat is raised too,
 * live or over (W17): such a turn took its marks from one before it, straight or
 * through another, so a mark that comes after has to follow. Which one it
 * followed is not stored, so all of them are raised: never too few. So is the turn
 * running in the chat now, whoever started it: what an earlier turn left running may
 * have read while it ran, as on one computer every turn the chat holds is raised (W20).
 *
 * @param store - The run store.
 * @param runId - The run.
 * @returns The runs that carried no such mark before.
 * @throws {MarkNotKeptError} When its chat's row could not keep it; no run is marked then.
 */
export function addOutsiderMark(store: ChatRunMarks, runId: string): string[] {
  const run = store.get(runId);
  if (!run) return [];
  const later = store
    .listForChat(run.sessionId)
    .filter((one) => one.chatSeq > run.chatSeq && (one.openedBy === 'runtime' || isLive(one)));
  const rose: string[] = [];
  const newly = store.transaction(() => {
    const unmarked = [run, ...later].flatMap(({ id }) => {
      const marked = runCarriesOutsiderMark(store, id);
      if (store.frozen.addOutsiderMark(id)) rose.push(id);
      return marked ? [] : [id];
    });
    // Each time, not only the first: the chat's clean turn since may have ended what it kept.
    keeper?.(runId);
    return unmarked;
  });
  rose.forEach(tell);
  return newly;
}

/** Whether a run is under way, or on its way to its computer. */
const isLive = (run: TurnRun): boolean =>
  run.status === 'starting' || run.status === 'started' || run.status === 'running';

/**
 * The runs that keep a mark their chat's row cannot: its last one that started, live or over, and
 * every later one that may have reached its computer, though the home never saw it start.
 */
function lastRuns(store: ChatRunMarks, chatId: string): TurnRun[] {
  const runs = store.listForChat(chatId);
  const last = runs.map((run) => run.startedAt !== null).lastIndexOf(true);
  return runs.filter((run, at) => at === last || (at > last && maybeSent(store.frozen, run)));
}

/**
 * Put the outsider mark on a chat's last runs, and one under way, when the chat's own row cannot
 * keep it: the next start reads it there ({@link lastRunMarked}), also after a restart (W20).
 *
 * @param store - The run store.
 * @param chatId - The chat.
 * @returns Whether there was a run to keep it: with none, nothing of the chat's reached a computer.
 */
export function markLastRun(store: ChatRunMarks, chatId: string): boolean {
  const live = store.listForChat(chatId).filter(isLive);
  const ids = new Set([...lastRuns(store, chatId), ...live].map((run) => run.id));
  for (const id of ids) if (store.frozen.addOutsiderMark(id)) tell(id);
  return ids.size > 0;
}

/**
 * Whether the last run that started in a chat, or a later one that may have reached its computer,
 * carries the outsider mark.
 *
 * @param store - The run store.
 * @param chatId - The chat.
 */
export function lastRunMarked(store: ChatRunMarks, chatId: string): boolean {
  return lastRuns(store, chatId).some((run) => runCarriesOutsiderMark(store, run.id));
}

let keeper: ((runId: string) => void) | null = null;

/**
 * Install what keeps a run's mark on its chat, in the transaction that writes
 * it on the run: a home's startup does (W17). `null` withdraws it.
 *
 * @param keep - Told the run; throws {@link MarkNotKeptError} when it cannot keep it.
 */
export function installRunMarkKeeper(keep: ((runId: string) => void) | null): void {
  keeper = keep;
}

let raised: ((runId: string) => void) | null = null;

/**
 * Install what follows a run's mark: a home's startup signs the run's live
 * rules copy again with it (W17). `null` withdraws it.
 *
 * @param listener - Told the run, once the write that raised it has committed.
 */
export function installRunMarkRaised(listener: ((runId: string) => void) | null): void {
  raised = listener;
}

/** Tell the listener after the current transaction, which is synchronous, has ended. */
function tell(runId: string): void {
  if (raised) queueMicrotask(() => raised?.(runId));
}

/**
 * Whether a run's stored marks carry the outsider mark; `false` for a run that does not exist.
 *
 * @param store - The run store.
 * @param runId - The run.
 */
export function runCarriesOutsiderMark(store: RunMarks, runId: string): boolean {
  const columns = store.frozen.of(runId);
  return columns !== undefined && marksCarryOutsider(columns.startMarks);
}

/**
 * Whether a run's stored marks carry the outsider mark.
 *
 * @param marks - The run's `marks` column, as stored.
 */
function marksCarryOutsider(marks: string | null): boolean {
  if (marks === null) return false;
  try {
    return (JSON.parse(marks) as { outsider?: unknown }).outsider === true;
  } catch {
    // A column that cannot be read counts as marked: more marked, never fewer.
    return true;
  }
}
