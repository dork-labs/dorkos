/**
 * What a `mini-app` bar guards: the doors a mini app's own pages write through.
 * `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-mini-app-bar
 */

/**
 * The checks a `mini-app` bar may run (`HttpSurface.miniAppDoor`), each the one its hand routes
 * ran on the real request and the mini app its path names. A closed list: a new one is an edit
 * here, with its routes named.
 *
 * - `own-write`: writing one mini app's own data, screen data, secrets and settings
 *   (`PUT /api/extensions/:id/data` and its siblings): a write stamped by another mini app is
 *   refused, then an agent DorkOS verified passes, and anyone else needs the person's session
 *   where login is on.
 * - `window`: asking for a video link (`POST /api/extensions/:id/media-tickets`): only a person's
 *   own DorkOS window, and never a write stamped by another mini app.
 */
export const MINI_APP_DOORS = ['own-write', 'window'] as const;

/** One of {@link MINI_APP_DOORS}. */
export type MiniAppDoor = (typeof MINI_APP_DOORS)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'mini-app'`, which check it runs. */
    miniAppDoor?: MiniAppDoor;
  }
}
