import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import { UNTITLED_CHAT_TITLE } from '@dorkos/shared/session-link';
import { parseEventPayload, subscribeEventStream, type GetServerPort } from '../event-stream';
import { askDeepLink, askerName } from '../notifications/copy';
import { parseInteractionPending, parseInteractionResolvedId } from '../notifications/frames';
import { readChatTitle, readPendingAsks } from '../notifications/waiting';

/**
 * Which chats are waiting on you, by name, for the menu-bar menu.
 *
 * `agent-activity.ts` counts them; this names them. It follows the same shared
 * stream, and because that stream has no snapshot it asks the server for the
 * whole list each time the stream comes up.
 *
 * @module main/waiting-chats
 */

/** One chat waiting on a person. */
export interface WaitingChat {
  /** The chat's id. */
  sessionId: string;
  /** Who is asking, and in which chat once its title is known. */
  label: string;
  /** The client route that opens it. */
  route: string;
}

/** Options for {@link watchWaitingChats}. */
export interface WaitingChatsOptions {
  /** Point-in-time accessor for the server's port; `null` while no server is running. */
  getPort: GetServerPort;
  /** Called with the whole list, longest wait first, whenever it may have changed. */
  onChange: (chats: WaitingChat[]) => void;
  /** Where frames come from. Defaults to the shared event stream. */
  subscribe?: typeof subscribeEventStream;
}

/** A running watch on the chats that are waiting. */
export interface WaitingChatsWatch {
  /** Stop watching and drop the connection. */
  stop(): void;
}

/**
 * Watch which chats are waiting on a person.
 *
 * @param options - See {@link WaitingChatsOptions}.
 * @returns A handle that stops the watch.
 */
export function watchWaitingChats(options: WaitingChatsOptions): WaitingChatsWatch {
  const { getPort, onChange, subscribe = subscribeEventStream } = options;
  /** Every open request, by its own id: one chat can have several. */
  const asks = new Map<string, InteractionPendingEvent>();
  /** Chat titles, by chat id; `null` while one is being read or could not be. */
  const titles = new Map<string, string | null>();
  /** The stream connection being followed. A read begun on an earlier one is dropped. */
  let connection = 0;
  /** Requests that ended since this connection came up, so a slower read cannot bring one back. */
  const ended = new Set<string>();

  const report = (): void => {
    const chats = new Map<string, WaitingChat>();
    const oldestFirst = [...asks.values()].sort(
      (a, b) => a.interaction.startedAt - b.interaction.startedAt
    );
    for (const ask of oldestFirst) {
      if (chats.has(ask.sessionId)) continue;
      const title = titles.get(ask.sessionId);
      const who = askerName(ask);
      chats.set(ask.sessionId, {
        sessionId: ask.sessionId,
        label: title ? `${who}: ${title}` : who,
        route: askDeepLink(ask),
      });
    }
    onChange([...chats.values()]);
  };

  const add = (ask: InteractionPendingEvent): void => {
    asks.set(ask.interaction.id, ask);
    if (!titles.has(ask.sessionId)) void learnTitle(ask.sessionId);
  };

  const remove = (matches: (ask: InteractionPendingEvent) => boolean): void => {
    let changed = false;
    for (const [id, ask] of asks) {
      if (!matches(ask)) continue;
      asks.delete(id);
      changed = true;
    }
    if (!changed) return;
    // Keep titles only for the chats still listed, so the map cannot grow for good.
    const listed = new Set([...asks.values()].map((ask) => ask.sessionId));
    for (const id of titles.keys()) if (!listed.has(id)) titles.delete(id);
    report();
  };

  async function learnTitle(sessionId: string): Promise<void> {
    titles.set(sessionId, null);
    const title = await readChatTitle(getPort, sessionId);
    // Answered meanwhile, or the stream already sent a newer title.
    if (titles.get(sessionId) !== null) return;
    setTitle(sessionId, title);
  }

  function setTitle(sessionId: string, raw: string | null): void {
    const title = raw?.replace(/\s+/g, ' ').trim();
    if (!title || title === UNTITLED_CHAT_TITLE || titles.get(sessionId) === title) return;
    titles.set(sessionId, title);
    report();
  }

  async function seed(): Promise<void> {
    connection += 1;
    const mine = connection;
    ended.clear();
    const waiting = await readPendingAsks(getPort);
    if (!waiting || mine !== connection) return;
    for (const ask of waiting) if (!ended.has(ask.interaction.id)) add(ask);
    report();
  }

  function onFrame({ name, data }: { name: string; data: string }): void {
    switch (name) {
      case 'interaction_pending': {
        const ask = parseInteractionPending(data);
        if (!ask) return;
        add(ask);
        report();
        return;
      }
      case 'interaction_resolved': {
        const id = parseInteractionResolvedId(data);
        if (!id) return;
        ended.add(id);
        remove((ask) => ask.interaction.id === id);
        return;
      }
      case 'session_removed': {
        const sessionId = parseEventPayload(data)?.sessionId;
        remove((ask) => ask.sessionId === sessionId);
        return;
      }
      case 'session_upserted': {
        const session = parseEventPayload(data)?.session as
          { id?: unknown; title?: unknown } | null | undefined;
        if (typeof session?.id !== 'string' || typeof session.title !== 'string') return;
        if (titles.has(session.id)) setTitle(session.id, session.title);
        return;
      }
    }
  }

  const forget = (): void => {
    connection += 1;
    asks.clear();
    titles.clear();
    ended.clear();
  };

  const subscription = subscribe(
    { getPort },
    {
      onFrame,
      onConnected: () => void seed(),
      // Unknown is not "still waiting": the list comes back with the stream.
      onConnectionLost: () => {
        forget();
        report();
      },
    }
  );

  return {
    stop(): void {
      subscription.unsubscribe();
      forget();
    },
  };
}
