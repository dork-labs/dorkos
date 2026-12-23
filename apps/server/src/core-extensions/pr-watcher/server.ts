/**
 * PR Watcher's server half (spec `one-wake-and-watchers` §11): an agent calls
 * `watch_pull_request` and ends its turn; a poll reads the pull request through
 * the person's GitHub connection and wakes that chat once for each change.
 *
 * It uses only `ctx`. The watch itself (what to read, what is new, the words
 * and the ids) is `watch-core.ts`, a copy of the `@dorkos/pr-watch` package's
 * core, which also runs on its own as the `pr-watch` command.
 *
 * Where the person subscribed PR Watcher to GitHub's events in Settings, an
 * event is a hint to poll its watch early (O12); PR Watcher never subscribes
 * itself, and the scheduled poll stays the fallback.
 */
import type {
  DataProviderContext,
  ExtensionConnectionEvent,
  ServerExtensionRegister,
  WakesApi,
} from '@dorkos/extension-api/server';
import {
  hintPolls,
  hintReadAt,
  paceAllows,
  readEventHint,
  watchesForHint,
  type HintPolls,
} from './event-hint.js';
import { connectionReader } from './github-reader.js';
import {
  WatchReadError,
  formatPrRef,
  parseEvents,
  parsePrRef,
  pollWatch,
  prLabel,
  startWatch,
  type GitHubReader,
  type WatchState,
} from './watch-core.js';

/** What PR Watcher keeps in `ctx.storage`: one watch per registration id. */
interface Stored {
  watches: Record<string, WatchState>;
}

/** §11.6: one message for no connection and for one not allowed yet. */
const NO_CONNECTION = 'Connect GitHub and allow PR Watcher to read it in Settings, then ask again.';

/** How often the poll loop wakes, in seconds. Each watch keeps its own pace. */
const TICK_SECONDS = 60;

const register: ServerExtensionRegister = async (_router, ctx) => {
  const { wakes, connections } = ctx;
  if (!wakes || !connections) {
    console.error('[pr-watcher] Needs ctx.wakes and ctx.connections; is it running on its own?');
    return;
  }
  const reader = connectionReader(connections);
  const store = storeOf(ctx);

  ctx.tools.handle('watch_pull_request', (input, call) =>
    watchPullRequest(input, call.callId, { reader, wakes, store, connections })
  );

  // One poll at a time, scheduled or early, so two never save over each other.
  let chain: Promise<void> = Promise.resolve();
  const oneAtATime = (fn: () => Promise<void>) => {
    const next = chain.then(fn).catch((err) => console.error('[pr-watcher] Poll failed:', err));
    chain = next;
    return next;
  };
  const deps = { reader, wakes, store };

  let tickWaiting = false;
  ctx.schedule(TICK_SECONDS, async () => {
    if (tickWaiting) return;
    tickWaiting = true;
    try {
      await oneAtATime(() =>
        pollWatches(deps, (w, now) => w.nextReadAt <= now || w.notAfter <= now)
      );
    } finally {
      tickWaiting = false;
    }
  });

  const hints = hintPolls((ids) =>
    oneAtATime(() => pollWatches(deps, (w, now, id) => ids.includes(id) && paceAllows(w, now)))
  );
  const stopEvents =
    typeof connections.onEvent === 'function'
      ? connections.onEvent((event) => takeHint(event, { wakes, store, hints }))
      : undefined;
  return () => {
    stopEvents?.();
    hints.stop();
  };
};

export default register;

/** Saved watches, with every change made one at a time. */
interface WatchStore {
  all(): Promise<Record<string, WatchState>>;
  put(id: string, state: WatchState): Promise<void>;
  drop(id: string): Promise<void>;
}

function storeOf(ctx: DataProviderContext): WatchStore {
  let chain: Promise<unknown> = Promise.resolve();
  const change = (fn: (s: Stored) => void) => {
    const next = chain.then(async () => {
      const stored = (await ctx.storage.loadData<Stored>()) ?? { watches: {} };
      fn(stored);
      await ctx.storage.saveData(stored);
    });
    chain = next.catch(() => undefined);
    return next;
  };
  return {
    all: async () => ((await ctx.storage.loadData<Stored>()) ?? { watches: {} }).watches,
    put: (id, state) =>
      change((s) => {
        s.watches[id] = state;
      }),
    drop: (id) =>
      change((s) => {
        delete s.watches[id];
      }),
  };
}

interface ToolDeps {
  reader: GitHubReader;
  wakes: WakesApi;
  store: WatchStore;
  connections: NonNullable<DataProviderContext['connections']>;
}

/** §11.2: check the connection, read once, register, save, answer. */
async function watchPullRequest(input: unknown, callId: string, deps: ToolDeps): Promise<string> {
  const args = (input ?? {}) as { pr?: unknown; events?: unknown; hours?: unknown };
  const ref = typeof args.pr === 'string' ? parsePrRef(args.pr) : null;
  if (!ref) return 'Name the pull request as owner/repo#123 or its GitHub URL.';
  const names = Array.isArray(args.events)
    ? args.events.filter((e): e is string => typeof e === 'string')
    : undefined;
  const events = parseEvents(names);
  if (!events) return 'events takes merged, closed, checks_failed, checks_passed, review and comment.';
  const hours =
    typeof args.hours === 'number' && Number.isInteger(args.hours)
      ? Math.min(Math.max(args.hours, 1), 720)
      : 168;

  const statuses = await deps.connections.status();
  if (!statuses.some((s) => s.service === 'github' && s.granted)) return NO_CONNECTION;

  const label = prLabel(ref);
  const now = Date.now();
  const notAfter = now + hours * 3_600_000;
  let started;
  try {
    started = await startWatch(deps.reader, ref, events, notAfter, now);
  } catch (err) {
    if (err instanceof WatchReadError && err.reason === 'spend_refused') {
      return `A spending limit refused PR Watcher's reads, so it can't watch ${label}.`;
    }
    return `PR Watcher couldn't read ${label}. Check its name, and that your GitHub connection can see it.`;
  }
  if (started.alreadyDone) return `${label} is already ${started.alreadyDone}.`;
  if (!started.state) return `PR Watcher couldn't read ${label}.`;

  let registrationId: string;
  try {
    const watch = await deps.wakes.register({ callId, label, watches: formatPrRef(ref), notAfter });
    registrationId = watch.id;
  } catch (err) {
    return refusalWords((err as { code?: string }).code, (err as Error).message);
  }
  await deps.store.put(registrationId, started.state);
  const until = new Date(notAfter).toISOString().slice(0, 16).replace('T', ' ');
  return `Watching ${label} until ${until} UTC. This chat wakes when it changes.`;
}

/** Plain words for a refused registration. */
function refusalWords(code: string | undefined, message: string): string {
  if (code === 'limit_reached') {
    return 'This chat is already waiting on as many things as it can. Stop one, then ask again.';
  }
  if (code === 'no_chat' || code === 'chat_not_wakeable') {
    return "This chat can't be woken, so PR Watcher can't watch for it.";
  }
  return `PR Watcher couldn't start the watch: ${message}`;
}

/**
 * Security's conditions 9 to 11 on O12: an event names the watches that chose
 * its kind of change and asks for an early poll of the active ones, at their
 * fastest pace and no sooner, so a stranger's hints never cost more reads than
 * the poll could spend on its own. It stores nothing, never fires, and
 * resolves at once, so a flood of events cannot fail or pile up.
 */
async function takeHint(
  event: ExtensionConnectionEvent,
  deps: { wakes: WakesApi; store: WatchStore; hints: HintPolls }
): Promise<void> {
  try {
    const hint = readEventHint(event);
    if (!hint) return;
    const watches = await deps.store.all();
    // A watch whose scheduled poll comes as soon as its pace allows needs no early one.
    const early = watchesForHint(hint, watches).flatMap((id) => {
      const at = hintReadAt(watches[id]);
      return at === null ? [] : [{ id, at }];
    });
    if (early.length === 0) return;
    const registrations = await deps.wakes.list({ registrationIds: early.map((e) => e.id) });
    const active = new Set(registrations.filter((r) => r.state === 'active').map((r) => r.id));
    for (const { id, at } of early) if (active.has(id)) deps.hints.ask(id, at);
  } catch (err) {
    // The scheduled poll still finds the change; the event's words stay out of the log.
    console.error('[pr-watcher] Could not read an event:', (err as Error).message);
  }
}

/** Which saved watches a poll reads. */
type PollPick = (state: WatchState, now: number, id: string) => boolean;

/**
 * §11.3: poll the picked watches, fire each change in order, and save a
 * watch's state only once every fire answered. A scheduled poll picks the
 * watches that are due; an early one, the watches an event named. Both run
 * here, so `watch-core.ts` alone decides what is new and which id it has.
 */
async function pollWatches(
  deps: { reader: GitHubReader; wakes: WakesApi; store: WatchStore },
  pick: PollPick
) {
  const watches = await deps.store.all();
  const now = Date.now();
  const due = Object.entries(watches).filter(([id, w]) => pick(w, now, id));
  if (due.length === 0) return;
  // A watch a person or agent stopped, or that DorkOS ended, is dropped before it costs a read.
  const registrations = await deps.wakes.list({ registrationIds: due.map(([id]) => id) });
  const active = new Set(registrations.filter((r) => r.state === 'active').map((r) => r.id));

  for (const [id, state] of due) {
    if (!active.has(id)) {
      await deps.store.drop(id);
      continue;
    }
    const result = await pollWatch(deps.reader, state, now);
    if (result.ended === 'deadline') {
      await deps.store.drop(id);
      continue;
    }
    let delivered = true;
    for (const fire of result.fires) {
      try {
        await deps.wakes.fire({
          registrationId: id,
          eventId: fire.eventId,
          text: fire.text,
          final: fire.final,
        });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'ended' || code === 'not_found') {
          await deps.store.drop(id);
        }
        delivered = false;
        break;
      }
    }
    if (!delivered) {
      // The same changes are found again next time, with the same ids; keep the pace and the count.
      const latest = (await deps.store.all())[id];
      if (latest) {
        await deps.store.put(id, {
          ...state,
          reads: result.state.reads,
          intervalMs: result.state.intervalMs,
          nextReadAt: result.state.nextReadAt,
        });
      }
      continue;
    }
    if (result.ended) await deps.store.drop(id);
    else await deps.store.put(id, result.state);
  }
}
