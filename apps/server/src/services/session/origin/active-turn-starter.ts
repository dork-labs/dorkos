/** Display-only provenance while one runtime send is in flight. */
import type { TurnStarter, AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { primaryOf } from '../resolution/session-key-registry.js';
import { logger } from '../../../lib/logger.js';

const LABELS: Record<TurnStarter, string> = {
  person: 'you',
  telegram: 'a Telegram message',
  slack: 'a Slack message',
  webhook: 'a webhook',
  'agent-message': 'a message from another agent',
  'outside-message': 'a message from outside DorkOS',
  agent: 'the agent itself',
  'room-messages': 'messages in the room',
  'refused-schedule': 'DorkOS, about a refused schedule',
  unknown: 'something DorkOS couldn’t identify',
};
const active = new Map<string, Set<{ starter: TurnStarter | undefined }>>();
const idleListeners = new Set<(sessionId: string) => void>();

/**
 * Hear when a chat has no send in flight, before its first one starts and after its last one
 * settles. Chat messaging clears the chat's steering then (C19).
 *
 * @param listener - Called with the chat's primary id.
 * @returns A function that stops listening.
 */
export function onTurnStartersIdle(listener: (sessionId: string) => void): () => void {
  idleListeners.add(listener);
  return () => idleListeners.delete(listener);
}

let warnedNoListener = false;

function idle(key: string): void {
  // Chat messaging registers when it loads; a process without it clears no steering, said once.
  if (idleListeners.size === 0 && !warnedNoListener) {
    warnedNoListener = true;
    logger.warn('[turn-starter] no module listens for idle chats; steering is not cleared here');
  }
  for (const listener of idleListeners) listener(key);
}

/** How many modules listen for idle chats, for the boot test. @internal */
export function turnStartersIdleListenerCount(): number {
  return idleListeners.size;
}

/** Record a send only while it runs; a stale settle cannot erase a newer send. */
export function beginTurnStarter(sessionId: string, starter: TurnStarter | undefined): () => void {
  const key = primaryOf(sessionId);
  if (!active.has(key)) idle(key);
  const entry = { starter };
  const entries = active.get(key) ?? new Set();
  entries.add(entry);
  active.set(key, entries);
  return () => {
    entries.delete(entry);
    if (entries.size === 0 && active.get(key) === entries) {
      active.delete(key);
      idle(key);
    }
  };
}

/** Missing or overlapping stamps never identify the person. */
export function activeTurnStarterOf(sessionId: string): string | undefined {
  const entries = active.get(primaryOf(sessionId));
  if (!entries?.size) return undefined;
  if (entries.size !== 1) return 'something DorkOS couldn’t identify';
  const starter = [...entries][0]!.starter;
  if (starter === undefined) return LABELS.unknown;
  return Object.hasOwn(LABELS, starter) ? LABELS[starter] : 'something DorkOS couldn’t identify';
}

/** Scope provenance to iteration, including errors, interruption and early iterator return. */
export async function* trackTurnStarter<T>(
  sessionId: string,
  starter: TurnStarter | undefined,
  events: AsyncIterable<T>
): AsyncGenerator<T> {
  const release = beginTurnStarter(sessionId, starter);
  try {
    yield* events;
  } finally {
    release();
  }
}

/** The registry seam wraps every runtime; this decorator changes no send arguments or authority. */
export function recordTurnStarters(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (
        (prop === 'sendMessage' || prop === 'executeCommandIntent') &&
        typeof target[prop] === 'function'
      ) {
        const start = (target[prop] as AgentRuntime['sendMessage']).bind(target);
        return (id: string, content: string, opts?: MessageOpts) =>
          trackTurnStarter(
            id,
            opts?.turnStarter ?? opts?.roomTurn?.turnStarter,
            start(id, content, opts)
          );
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
