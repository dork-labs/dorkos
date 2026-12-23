/**
 * Where a connected app's event meets the mini app it is routed to (spec
 * `one-wake-and-watchers` §10.3, O5). The connector delivery worker calls
 * {@link ExtensionConnectionEvents.deliver}; a running mini app's
 * `ctx.connections.onEvent` registers through {@link ExtensionConnectionEvents.register}.
 *
 * Delivery is at least once: `deliver` resolves `delivered` only after the
 * handler's promise resolves. `no_handler` (the mini app is off, stopped or
 * never asked) and a throw both leave the inbox row for a later retry.
 *
 * @module services/extensions/connections/extension-connection-events
 */

/** One event, as a mini app's handler receives it. Plain data. */
export interface ConnectionEventForApp {
  /** The inbox row's id: the same every time this event is delivered. */
  eventId: string;
  /** The service id the manifest declares, e.g. `github`. */
  service: string;
  /** The connected app's event type, one the manifest declares. */
  eventType: string;
  title: string;
  text: string;
  /** The payload's flattened leaves (§10.2); empty for a version 1 row. */
  fields: Record<string, string | number | boolean>;
  /** ISO 8601. */
  receivedAt: string;
}

/**
 * A mini app's handler for its routed events. `signal` aborts when the worker
 * stops waiting (the delivery's bound, or the end of its pass); the isolated
 * binder uses it to cancel the child's call. The public `ctx.connections.onEvent`
 * type names only the event, and an in-process handler may ignore the rest.
 */
export type ConnectionEventHandler = (
  event: ConnectionEventForApp,
  signal?: AbortSignal
) => void | Promise<void>;

/** What a delivery came to. */
export type ConnectionEventDelivery = 'delivered' | 'no_handler';

/** The registry the delivery worker and a mini app's `ctx` share. */
export interface ExtensionConnectionEvents {
  /** Register `extensionId`'s handler; the returned function removes it. One handler per mini app. */
  register(extensionId: string, handler: ConnectionEventHandler): () => void;
  /**
   * Hand one event to `extensionId`'s handler, with the worker's `signal`.
   * Rejects when the handler throws.
   */
  deliver(
    extensionId: string,
    event: ConnectionEventForApp,
    signal?: AbortSignal
  ): Promise<ConnectionEventDelivery>;
}

/** Build a registry. The server holds one, {@link extensionConnectionEvents}. */
export function createExtensionConnectionEvents(): ExtensionConnectionEvents {
  const handlers = new Map<string, ConnectionEventHandler>();
  return {
    register(extensionId, handler) {
      handlers.set(extensionId, handler);
      return () => {
        if (handlers.get(extensionId) === handler) handlers.delete(extensionId);
      };
    },
    async deliver(extensionId, event, signal) {
      const handler = handlers.get(extensionId);
      if (!handler) return 'no_handler';
      await handler(structuredClone(event), signal);
      return 'delivered';
    },
  };
}

/** The server's one registry. */
export const extensionConnectionEvents = createExtensionConnectionEvents();
