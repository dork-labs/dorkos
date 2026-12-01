/**
 * A Mac as the home other computers attach to (spec `space-computer-contract`
 * §4.6, step W6, DOR-5170). See `mac-home.ts`.
 *
 * Why this is in the server core, not a mini app: the core acts on it (it
 * answers links and dials and hands them to the core's relay registry), only
 * the core sees the channel (the sealed relay and its keys), and a mini app
 * cannot hold a listener of its own.
 *
 * @module services/core/mac-home
 */
export {
  MacHome,
  type MacHomeCodes,
  type MacHomeDeps,
  type MacHomeKey,
  type MacHomeKeyState,
  type MacHomeMint,
  type MacHomeMinter,
} from './mac-home.js';
export { openPipeListener, pipeOf, type PipeHandlers, type PipeListener } from './pipe-listener.js';
export {
  MAC_HOME_MAX_PIPES,
  MacHomePipeSchema,
  PipeIdSchema,
  bindPipeComputer,
  dropPipe,
  readPipes,
  savePipe,
  type MacHomePipe,
} from './pipe-store.js';

import type { MacHome } from './mac-home.js';

let live: MacHome | null = null;

/**
 * Hand over this Mac's home, made by startup on a person's own computer.
 * `null` clears it (shutdown, tests).
 *
 * @param home - The home, or `null`.
 */
export function setMacHome(home: MacHome | null): void {
  live = home;
}

/** This Mac's home, or `null` on a hub, an agent computer, or before startup made it. */
export function macHome(): MacHome | null {
  return live;
}
