/**
 * What removing a mini app may ask of the connection events routed to it
 * (spec `one-wake-and-watchers` §10.3, O5). The connectors domain builds the
 * port; startup puts it here once, so removal never imports connectors.
 *
 * @module services/extensions/removal/app-event-routes-port
 */

/** Ends the routed subscriptions of a mini app that is gone. */
export interface AppEventRoutesPort {
  /** End every subscription the mini app receives; returns how many were revoked. */
  endForRemovedApp(extensionId: string): number;
}

let appEventRoutes: AppEventRoutesPort | undefined;

/**
 * Put the server's port in, once, at startup.
 *
 * @param port - The connectors domain's port.
 * @throws Error when a port is already set.
 */
export function setAppEventRoutes(port: AppEventRoutesPort): void {
  if (appEventRoutes) throw new Error('The app event routes port is already set.');
  appEventRoutes = port;
}

/** The server's port, or `undefined` before startup set it (there is nothing to end then). */
export function getAppEventRoutes(): AppEventRoutesPort | undefined {
  return appEventRoutes;
}
