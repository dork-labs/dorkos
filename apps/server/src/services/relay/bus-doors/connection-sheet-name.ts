/**
 * How a "Confirm it's you" sheet names a chat connection: quoted and cut short,
 * since an agent may have chosen the name (Security, #3401 Should 2). Shared by
 * the connection routes that stay by hand and the mount's turn-on door.
 *
 * @module services/relay/bus-doors/connection-sheet-name
 */

/** The longest connection name the sheet shows before cutting it. */
const MAX_SHOWN_NAME = 40;

/**
 * A connection's name as the sheet shows it: quoted and cut short.
 *
 * @param name - The connection's label or type name.
 */
export function quotedName(name: string): string {
  const flat = name.replace(/\s+/g, ' ').trim();
  const cut = flat.length > MAX_SHOWN_NAME ? `${flat.slice(0, MAX_SHOWN_NAME - 1)}…` : flat;
  return `“${cut}”`;
}
