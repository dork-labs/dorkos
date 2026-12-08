/**
 * Where an owner's telemetry destination may point (DOR-5000).
 *
 * Checked when a destination is added or changed, and again before every send
 * and every test, so a config edited by hand meets the same rules:
 *
 * - `http` or `https` only, with no login, query or fragment in it;
 * - never a cloud metadata address (`169.254.0.0/16`, `100.100.100.200`,
 *   `fd00:ec2::254`, `metadata.google.internal`, `metadata`), where a key or a
 *   payload could reach the machine's own credentials. An IPv4 address carried
 *   inside an IPv6 one (mapped, compatible, NAT64) is checked as that IPv4
 *   address, and a name's trailing dots are dropped before comparing;
 * - on a hub (a server many people share), never this machine or a private
 *   network either, so one member cannot aim the hub at what sits beside it;
 * - plain `http` to another machine is allowed, as a self-hosted PostHog often
 *   is, and marked so the owner is told the data crosses the network
 *   unencrypted.
 *
 * The checks read the address as written. A name that resolves to a blocked
 * address later (DNS rebinding) is not caught here; that residual is accepted
 * and documented in `docs/self-hosting/telemetry.mdx`.
 *
 * @module services/telemetry/sink/destination-address
 */

/** What a checked address allows. */
export type DestinationAddressVerdict =
  | { readonly ok: true; readonly address: string; readonly unencrypted: boolean }
  | { readonly ok: false };

/** How strictly to check. */
export interface DestinationAddressRules {
  /** Whether a path after the host is allowed (an OTLP or DorkOS base), or only an origin. */
  readonly pathAllowed: boolean;
  /** Whether this server is a hub, which also refuses this machine and private networks. */
  readonly hub: boolean;
}

/** The four bytes of an IPv4 address, or `null` when the host is not one. */
function ipv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  const bytes = parts.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : null;
}

/** The eight 16-bit groups of a bracketed IPv6 host as the URL parser writes it, or `null`. */
function ipv6Groups(host: string): number[] | null {
  const match = /^\[([0-9a-f:]+)\]$/.exec(host);
  if (!match) return null;
  const [head, tail, extra] = match[1]!.split('::');
  if (extra !== undefined) return null;
  const parse = (part: string | undefined) => (part ? part.split(':') : []);
  const left = parse(head);
  const right = parse(tail);
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(Math.max(fill, 0)).fill('0'), ...right];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => parseInt(group, 16));
}

/**
 * The IPv4 address an IPv6 host carries: mapped (`::ffff:a.b.c.d`), translated
 * (`::ffff:0:a.b.c.d`), compatible (`::a.b.c.d`) or NAT64 (`64:ff9b::a.b.c.d`,
 * `64:ff9b:1::/48`). `null` when it carries none (`[::1]` and `[::]` included).
 */
function embeddedIpv4(host: string): number[] | null {
  const groups = ipv6Groups(host);
  if (!groups) return null;
  const [a, b, c, d, e, f, high, low] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const zeroHead = a === 0 && b === 0 && c === 0 && d === 0;
  const carries =
    (zeroHead && e === 0 && (f === 0xffff || (f === 0 && high !== 0))) ||
    (zeroHead && e === 0xffff && f === 0) ||
    (a === 0x64 && b === 0xff9b && (c === 0 || c === 1));
  return carries ? [high >> 8, high & 255, low >> 8, low & 255] : null;
}

/** Whether a host is a cloud metadata address. */
function isMetadata(host: string, v4: number[] | null): boolean {
  if (v4 && v4[0] === 169 && v4[1] === 254) return true;
  if (v4 && v4.join('.') === '100.100.100.200') return true;
  return host === '[fd00:ec2::254]' || host === 'metadata.google.internal' || host === 'metadata';
}

/** A host as compared: lower case, with every trailing dot dropped (`localhost.`). */
function comparable(host: string): string {
  return host.toLowerCase().replace(/\.+$/, '');
}

/** Whether a host names this machine. */
export function isLoopbackHost(raw: string): boolean {
  const host = comparable(raw);
  const v4 = ipv4(host) ?? embeddedIpv4(host);
  if (v4) return v4[0] === 127;
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]';
}

/** Whether a host is on a private or unspecified network. */
function isPrivate(host: string, v4: number[] | null): boolean {
  if (v4) {
    const [a, b] = v4 as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return host === '[::]' || /^\[f[cd][0-9a-f]{0,2}:/.test(host) || /^\[fe[89ab]/.test(host);
}

/**
 * Check an address an owner gave for a destination.
 *
 * @param raw - The address as typed or stored.
 * @param rules - Whether a path is allowed, and whether this is a hub.
 * @returns The normalized address (no trailing slash) and whether it is
 *   unencrypted, or a refusal.
 */
export function checkDestinationAddress(
  raw: string,
  rules: DestinationAddressRules
): DestinationAddressVerdict {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false };
  if (url.username || url.password || url.search || url.hash) return { ok: false };
  if (!rules.pathAllowed && url.pathname !== '/') return { ok: false };
  const host = comparable(url.hostname);
  const v4 = ipv4(host) ?? embeddedIpv4(host);
  if (isMetadata(host, v4)) return { ok: false };
  const loopback = isLoopbackHost(host);
  if (rules.hub && (loopback || isPrivate(host, v4))) return { ok: false };
  const path = url.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    address: `${url.origin}${path}`,
    unencrypted: url.protocol === 'http:' && !loopback,
  };
}
