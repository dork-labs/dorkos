/** Socket, Host, and Origin boundary for the connector-only loopback listener. */
import type { IncomingMessage } from 'node:http';

/** Whether a network address is an IPv4 or IPv6 loopback address. */
function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.') ||
    address.startsWith('::ffff:127.')
  );
}

/** Recover the hostname from an HTTP Host header without accepting junk. */
function hostName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(`http://${value}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return undefined;
  }
}

/** The port a Host header names, or `undefined` when it names none or is junk. */
function hostPort(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(`http://${value}`).port || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a Host header names the listener's loopback interface on its own bound port:
 * an exact name and port, so a page reaching another loopback port cannot pass (C10-5b).
 */
function isLoopbackHost(value: string | undefined, boundPort: number | undefined): boolean {
  const hostname = hostName(value);
  if (hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '::1') return false;
  return boundPort !== undefined && hostPort(value) === String(boundPort);
}

/** The JSON-RPC refusal an MCP client is answered with, status 403. */
export const LOOPBACK_REFUSAL = {
  jsonrpc: '2.0',
  error: { code: -32002, message: 'Loopback origin required' },
  id: null,
} as const;

/**
 * Whether a request clears the loopback boundary: a loopback TCP peer, a Host that
 * names a loopback name with the listener's own bound port, plus, for a browser, the
 * listener's exact HTTP origin.
 *
 * Native MCP clients normally omit Origin and are accepted after the socket and
 * Host checks. Browsers must present the listener's exact HTTP origin.
 *
 * @param req - The raw Node request, read before anything else is.
 * @param boundPort - The port the listener is bound to; none yet refuses everything.
 * @returns `true` when the request may go on.
 */
export function clearsConnectorRuntimeLoopback(
  req: IncomingMessage,
  boundPort: number | undefined
): boolean {
  const host = req.headers.host;
  if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(host, boundPort)) {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'http:' && parsed.host === host;
  } catch {
    return false;
  }
}
