/**
 * The one way a DorkOS rate limiter decides "who is this" (DOR-1711).
 *
 * Every limiter in the server — sign-in, `/mcp`, the two A2A ones, each
 * extension's data proxy, the admin routes and the relay binding probe — used to
 * take `express-rate-limit`'s default key, `req.ip`. That looks like a
 * network fact and is not one: the server ran `trust proxy, 1` so a reverse
 * proxy could report the real scheme, and Express derived `req.ip` from
 * `X-Forwarded-For`. On a direct connection the "first proxy" IS the caller, so
 * a client that sends a different `X-Forwarded-For` on every request lands in a
 * different bucket every time and is never limited at all. The limiter that
 * matters most, the 10-attempts-per-15-minutes brake on password guessing,
 * counted nothing.
 *
 * So the trust is stated instead of inherited. By default the key is the TCP
 * peer address, which no header can move. `DORKOS_TRUST_PROXY=true` says a
 * proxy really is in front, and only then does the forwarded chain decide.
 *
 * @module middleware/rate-limit-key
 */
import { isIP, isIPv6 } from 'node:net';
import { Address6 } from 'ip-address';
import { env } from '../env.js';
import { currentServerRole } from '../lib/server-role.js';
import type { RequestFacts } from '../http/request-facts.js';

/**
 * The key when no address can be read at all — a socket already torn down.
 *
 * One shared bucket rather than a pass, because "unknown" is not a client and a
 * limiter that opens up when it cannot identify anyone is a limiter with an
 * off switch.
 */
const UNKNOWN_CLIENT_KEY = 'unknown';

/**
 * Whether `X-Forwarded-For` may name the client for rate-limiting purposes.
 *
 * Read per call, not captured at mount time, so the answer is the operator's
 * current one wherever a limiter is built.
 */
export function forwardedForIsTrusted(): boolean {
  return env.DORKOS_TRUST_PROXY === true;
}

/**
 * The rate-limit bucket key for one request.
 *
 * ## What the default costs, and why it is still the default
 *
 * Untrusted (the default), the key is the TCP peer address. DorkOS's own
 * ngrok tunnel runs IN this process and forwards to the local port, so every
 * request that arrives through it has a loopback peer and they all share one
 * bucket. That is the STRICT direction — a remote caller through the tunnel can
 * no longer spread itself across unlimited buckets by rotating a header — and
 * for a single-operator system whose remote clients are that operator's own
 * phone and agents, one bucket at 60/minute is not a ceiling anybody meets. An
 * operator who genuinely needs per-client buckets behind a proxy they control
 * sets `DORKOS_TRUST_PROXY=true` and accepts what that means: whoever can reach
 * the proxy's upstream can write the key.
 *
 * The address is normalized through {@link clientAddressKey}, which folds the `::ffff:127.0.0.1` form a dual-stack
 * listener reports back to `127.0.0.1` (so one client is one bucket whichever
 * shape Node hands us) and masks a real IPv6 address to its /56 network — an
 * IPv6 client is routinely handed far more than one address, and keying on the
 * full address would let it rotate through them the same way a forged header
 * once did.
 *
 * @param request - The facts of the request being counted (`honoRequestFacts`);
 *   only its two addresses are read.
 * @returns The bucket key.
 */
export function rateLimitKey(
  request: Pick<RequestFacts, 'peerAddress' | 'forwardedAddress'>
): string {
  return addressKey(forwardedForIsTrusted() ? request.forwardedAddress : request.peerAddress);
}

/**
 * The bucket key for a limiter that one caller must never be able to fill for
 * everybody else: the `/mcp` bad-key throttle (DOR-4205).
 *
 * {@link rateLimitKey}'s shared loopback bucket is the strict direction for a
 * limiter that only slows a caller down. It is the wrong one for a limiter that
 * refuses before the key is checked: through the own tunnel or managed access
 * every caller has the loopback peer, so a stranger's ten junk keys would lock
 * the owner's valid key out too. Requests marked `own-tunnel` or `managed`
 * (`ingress-mark.ts`) are therefore keyed by the rightmost `X-Forwarded-For`
 * entry. Only the in-process ngrok agent reaches those listeners, and ngrok's
 * edge adds the address it saw last, so that entry is the edge-observed client
 * and a caller's own `X-Forwarded-For` only ever lands to its left. A hub is
 * keyed by {@link hubClientKey} instead, and never by a forwarded header.
 * Every other request (the main listener, the network) keeps
 * {@link rateLimitKey}, so no new header is trusted on a direct connection.
 *
 * @param request - The facts of the request being counted (`honoRequestFacts`).
 * @returns The bucket key, or `null` on a hub whose request names no client
 *   it can trust: the limiter refuses that request.
 */
export function edgeClientRateLimitKey(
  request: Pick<RequestFacts, 'peerAddress' | 'forwardedAddress' | 'ingress' | 'headers'>
): string | null {
  if (currentServerRole() === 'hub') return hubClientKey(request.headers[FLY_CLIENT_IP]);
  if (request.ingress === 'own-tunnel' || request.ingress === 'managed') {
    return addressKey(request.forwardedAddress);
  }
  return rateLimitKey(request);
}

/** The header a hub's platform sets to the client address it saw. */
const FLY_CLIENT_IP = 'fly-client-ip';

/**
 * The bucket key for a request to a hub, or `null` when it names no client
 * that can be trusted.
 *
 * A hub's front door never forwards a request: it has the platform deliver
 * the client's own request to the hub, which sets `Fly-Client-IP` to the
 * address it saw. A forwarded header (`X-Forwarded-For`, `Forwarded`) holds
 * whatever the client sent and is never read here. The rules are the front
 * door's own: exactly one copy, which must parse as an IP address; an IPv4
 * address mapped into IPv6 counts as the IPv4 address, and any other IPv6
 * address as its /64 network. Anything else is `null`, and the limiter
 * refuses the request rather than put it in a bucket it shares with others.
 *
 * This holds only while a hub is reachable through its front door alone: a
 * hub with an address of its own would take the header from anyone.
 *
 * @param value - The request's `Fly-Client-IP`, as Node parsed it.
 * @returns The bucket key, or `null`.
 * @internal Exported for testing.
 */
export function hubClientKey(value: string | string[] | undefined): string | null {
  // Node joins a header sent twice into one value with a comma.
  if (typeof value !== 'string' || value.includes(',')) return null;
  const address = value.trim();
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;
  const parsed = new Address6(address);
  if (parsed.isMapped4()) return parsed.to4().correctForm();
  return new Address6(`${address}/64`).networkForm();
}

/** One address as a bucket key, or the shared unknown bucket when there is none. */
function addressKey(address: string | undefined): string {
  if (!address) return UNKNOWN_CLIENT_KEY;
  // A `%zone` suffix (link-local IPv6) is part of the route, not the identity,
  // and the address parser cannot read it.
  const zone = address.indexOf('%');
  return clientAddressKey(zone === -1 ? address : address.slice(0, zone));
}

/** The IPv4-compatible range, `::a.b.c.d`. */
const IPV4_COMPATIBLE = new Address6('::/96');

/**
 * One client, one key, whatever shape its address arrives in.
 *
 * The rule `express-rate-limit`'s `ipKeyGenerator` applied, kept when that
 * package left (DOR-2796): an IPv4 address embedded in IPv6 (`::ffff:a.b.c.d`,
 * or the older `::a.b.c.d`) becomes the plain IPv4 address, and any other IPv6
 * address becomes its /56 network, because one client is routinely handed a
 * whole /56 to rotate through. Anything else is the key as it is.
 *
 * @param address - The client address, without a `%zone` suffix.
 * @returns The bucket key.
 */
export function clientAddressKey(address: string): string {
  if (!isIPv6(address)) return address;
  const parsed = new Address6(address);
  // `::` and `::1` sit in the IPv4-compatible range too; only the dotted
  // notation (`is4`) says an IPv4 address is really embedded.
  if (parsed.isMapped4() || (parsed.is4() && parsed.isInSubnet(IPV4_COMPATIBLE))) {
    return parsed.to4().correctForm();
  }
  return new Address6(`${address}/56`).networkForm();
}
