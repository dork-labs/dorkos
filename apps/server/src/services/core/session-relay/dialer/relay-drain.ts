/**
 * Pacing a read's parts on the computer's relay socket (step W8): each part
 * waits until the socket's send buffer has room, so a large answer never
 * fills it and trips the backlog limit that ends a stream.
 *
 * @module services/core/session-relay/dialer/relay-drain
 */
import type { RelaySocket } from './relay-dialer-types.js';

/** How full a socket's send buffer may be before a read's next part waits. */
export const RELAY_PART_BUFFER_BYTES = 2 * 1024 * 1024;

/** How often a waiting part looks at the send buffer again. */
const DRAIN_POLL_MS = 20;

/**
 * Wait until a socket's send buffer has room for another part of a read
 * (`agent-computer-server.ts`), so a large answer never fills it.
 *
 * @param socket - The socket the part goes out on.
 * @param stillOpen - Whether that socket is still the open connection.
 * @returns `false` when the connection went while waiting.
 */
export async function drained(socket: RelaySocket, stillOpen: () => boolean): Promise<boolean> {
  while (stillOpen() && socket.bufferedAmount > RELAY_PART_BUFFER_BYTES) {
    await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
  }
  return stillOpen();
}
