/**
 * The real WebSocket the computer dials its home with (`relay-dialer.ts`).
 *
 * - It never follows a redirect: the relay secret goes only to the pinned
 *   origin.
 * - It keeps Node's TLS checks as they are, so the secret is never sent to a
 *   server whose certificate is for another name.
 * - It takes at most one sealed frame per message, never the library's 100 MB,
 *   with no compression to inflate.
 * - An upgrade the home answers with a plain HTTP status is reported by that
 *   status alone (`refused`), never by its body, and then ends as a failed dial.
 *
 * @module services/core/session-relay/dialer/relay-socket
 */
import WebSocket from 'ws';
import { SESSION_RELAY_MAX_FRAME_LENGTH } from '@dorkos/shared/session-relay';
import type { RelaySocket } from './relay-dialer-types.js';

/**
 * The largest WebSocket message accepted: one sealed frame at the protocol's
 * cap, with room for the base64url and the frame's own JSON around it.
 */
const RELAY_MAX_SOCKET_PAYLOAD = SESSION_RELAY_MAX_FRAME_LENGTH + 4096;

/**
 * Open a WebSocket to the home.
 *
 * @param url - The pinned origin and path, as `wss://`.
 * @param headers - The upgrade's headers: the relay secret.
 */
export function connectRelaySocket(url: string, headers: Record<string, string>): RelaySocket {
  const socket = new WebSocket(url, {
    headers,
    maxPayload: RELAY_MAX_SOCKET_PAYLOAD,
    perMessageDeflate: false,
    followRedirects: false,
  });
  socket.on('unexpected-response', (_request, response) => {
    socket.emit('refused', response.statusCode ?? 0);
    // Still connecting, so this ends the attempt with `error` and `close`.
    socket.terminate();
  });
  return socket as unknown as RelaySocket;
}
