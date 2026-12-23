/**
 * The `ctx.connections` one extension instance gets (DOR-3547; spec
 * `one-wake-and-watchers` §10.3): `read` and `status` through the host's
 * {@link HostConnectionsApi}, and `onEvent`, which registers the instance's
 * handler with the server's {@link extensionConnectionEvents} registry under
 * this extension's id.
 *
 * Every handler it registers is tracked, so `release` removes it when the
 * extension shuts down or reloads, whether or not its own cleanup did. After
 * `release`, `onEvent` throws and registers nothing, as `agent.subscribe` does.
 *
 * @module services/extensions/connections/ctx-connections
 */
import type { ExtensionConnectionsApi } from '@dorkos/extension-api/server';
import type { HostConnectionsApi } from './extension-connections-ctx.js';
import {
  extensionConnectionEvents,
  type ConnectionEventHandler,
  type ExtensionConnectionEvents,
} from './extension-connection-events.js';

/** What {@link createCtxConnections} needs from the instance it serves. */
export interface CtxConnectionsOptions {
  /** Whether DorkOS gave up on this instance: it then reads nothing and registers nothing. */
  readonly disposed: () => boolean;
  /** Logs once that a given-up instance called `what`, and returns a no-op unsubscribe. */
  readonly inert: (what: string) => () => void;
  /** Cancels a read still in flight once the instance is given up on (C2). */
  readonly signal: AbortSignal;
  /** The registry to register with. Only tests pass one; the server's own by default. */
  readonly events?: ExtensionConnectionEvents;
}

/**
 * Build one instance's `ctx.connections` and the function that releases the
 * event handler it registered.
 *
 * @param extensionId - The extension the ctx was built for; never taken from the extension.
 * @param host - The host's reads for this copy.
 * @param options - See {@link CtxConnectionsOptions}.
 */
export function createCtxConnections(
  extensionId: string,
  host: HostConnectionsApi,
  options: CtxConnectionsOptions
): { api: ExtensionConnectionsApi; release: () => void } {
  const events = options.events ?? extensionConnectionEvents;
  const releases = new Set<() => void>();
  let released = false;
  const api: ExtensionConnectionsApi = {
    // A given-up instance reads nothing: the read would outlive the extension.
    read: (operation, params) =>
      options.disposed()
        ? Promise.reject(new Error('This extension was stopped, so it cannot read apps.'))
        : host.read(operation, params, options.signal),
    status: () => host.status(),
    onEvent(handler) {
      if (options.disposed()) return options.inert('connections.onEvent');
      if (released) {
        throw new Error(
          `connections.onEvent was called after the extension "${extensionId}" shut down or reloaded.`
        );
      }
      if (typeof handler !== 'function') {
        throw new TypeError('connections.onEvent needs a handler function.');
      }
      // One handler per extension: the registry replaces the last one, so
      // forget ours too, or `release` would keep a stale entry.
      for (const remove of [...releases]) remove();
      const remove = events.register(extensionId, handler as ConnectionEventHandler);
      let removed = false;
      const once = () => {
        if (removed) return;
        removed = true;
        releases.delete(once);
        remove();
      };
      releases.add(once);
      return once;
    },
  };
  return {
    api,
    release: () => {
      released = true;
      for (const remove of [...releases]) remove();
    },
  };
}
