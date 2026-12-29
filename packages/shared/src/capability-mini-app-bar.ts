/**
 * What a `mini-app` bar guards: the doors a mini app's own pages write through.
 * `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-mini-app-bar
 */

/**
 * The doors a mini app's page calls for the person in their own window (`api.forward`,
 * `api.rooms`). Each also needs the mini app installed, and hands the handler who is calling.
 *
 * - `forward-send`, `forward-allow`, `forward-drop`: send the person's words to an agent, allow
 *   the agent and send what was kept, or drop it.
 * - `forward-read`: the agent's answers, and who wrote each forward.
 * - `forward-agents-read`, `forward-agents`: read or change the agents it may reach.
 * - `room-read`, `room-reply`, `room-cursor`: read its rooms, reply in one, mark one read.
 */
export const MINI_APP_CALLER_DOORS = [
  'forward-send',
  'forward-allow',
  'forward-drop',
  'forward-read',
  'forward-agents-read',
  'forward-agents',
  'room-read',
  'room-reply',
  'room-cursor',
] as const;

/** One of {@link MINI_APP_CALLER_DOORS}. */
export type MiniAppCallerDoor = (typeof MINI_APP_CALLER_DOORS)[number];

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
 * - The rest are {@link MINI_APP_CALLER_DOORS}.
 */
export const MINI_APP_DOORS = ['own-write', 'window', ...MINI_APP_CALLER_DOORS] as const;

/** One of {@link MINI_APP_DOORS}. */
export type MiniAppDoor = (typeof MINI_APP_DOORS)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'mini-app'`, which check it runs. */
    miniAppDoor?: MiniAppDoor;
  }
}
