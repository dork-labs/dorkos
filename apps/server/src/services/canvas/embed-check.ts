/**
 * Whether a web page will let a canvas show it (DOR-5749).
 *
 * A canvas frames a web address directly, and a site that refuses to be framed
 * leaves a blank frame the viewer can't explain: the browser keeps the reason
 * to itself, and the app can't read it from a cross-origin frame. A DorkOS
 * published page is one such site. So before a web page goes on a canvas the
 * server asks once, with a `HEAD` request, and an agent that named a page that
 * refuses framing hears so at once, with the way that works, instead of being
 * told it succeeded.
 *
 * The request carries no cookies and no credentials, goes only over `https`,
 * and connects only to a public address: the address check runs inside the
 * connection's own name lookup, so a name that changes its answer between a
 * check and the connect can't slip a private address past it. Anything it
 * can't settle (a slow site, an error, a private or loopback host, plain
 * `http`) lets the page through as before.
 *
 * @module services/canvas/embed-check
 */
import dns, { type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

/** How long the check waits for a site's answer before letting the page through. */
const EMBED_CHECK_TIMEOUT_MS = 3_000;

const ipv4NotPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  ipv4NotPublic.addSubnet(address, prefix, 'ipv4');
}
const ipv6Public = new BlockList();
ipv6Public.addSubnet('2000::', 3, 'ipv6');
// Inside 2000::/3 but able to carry an IPv4 address: Teredo and 6to4.
const ipv6Tunnels = new BlockList();
ipv6Tunnels.addSubnet('2001::', 32, 'ipv6');
ipv6Tunnels.addSubnet('2002::', 16, 'ipv6');

/**
 * Whether an address is on the public internet. Only ordinary global unicast
 * counts; a mapped or tunnelled IPv4 address is never public here, whatever it
 * embeds.
 *
 * @internal Exported for testing.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !ipv4NotPublic.check(address, 'ipv4');
  if (family === 6) {
    return ipv6Public.check(address, 'ipv6') && !ipv6Tunnels.check(address, 'ipv6');
  }
  return false;
}

/** Every address a name has, from DNS itself: cancellable, and off the shared thread pool. */
async function resolveAll(hostname: string): Promise<LookupAddress[]> {
  const resolver = new dns.promises.Resolver({ timeout: EMBED_CHECK_TIMEOUT_MS, tries: 1 });
  const [v4, v6] = await Promise.all([
    resolver.resolve4(hostname).catch(() => [] as string[]),
    resolver.resolve6(hostname).catch(() => [] as string[]),
  ]);
  return [
    ...v4.map((address) => ({ address, family: 4 })),
    ...v6.map((address) => ({ address, family: 6 })),
  ];
}

/** A name lookup that refuses to hand the connection anything but public addresses. */
function publicOnlyLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number
  ) => void
): void {
  void resolveAll(hostname).then((addresses) => {
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(
        Object.assign(new Error('Not a public address.'), { code: 'ENOTPUBLIC' }),
        []
      );
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** The headers a framing decision reads, lower-cased, as one string each. */
export interface FramingHeaders {
  /** `X-Frame-Options`, when sent. */
  'x-frame-options'?: string;
  /** `Content-Security-Policy`, when sent (several joined with a comma). */
  'content-security-policy'?: string;
}

/**
 * Whether these response headers refuse every frame this app could be.
 *
 * `X-Frame-Options` of `DENY` or `SAMEORIGIN` refuses us: the canvas is never
 * the site's own origin. A `frame-ancestors` of `'none'`, or of `'self'` alone,
 * does the same. Anything else might allow the app, so it is not refused.
 *
 * @internal Exported for testing.
 */
export function refusesFraming(headers: FramingHeaders): boolean {
  const xfo = headers['x-frame-options']?.trim().toLowerCase();
  if (xfo === 'deny' || xfo === 'sameorigin') return true;
  const policy = headers['content-security-policy'] ?? '';
  for (const directive of policy.split(/[;,]/)) {
    const [name, ...sources] = directive.trim().toLowerCase().split(/\s+/);
    if (name !== 'frame-ancestors') continue;
    if (sources.length === 0) continue;
    if (sources.every((source) => source === "'none'" || source === "'self'")) return true;
  }
  return false;
}

/** Ask one site for its framing headers, or `null` when it can't be asked. */
export type FramingProbe = (url: URL) => Promise<FramingHeaders | null>;

/**
 * The real probe: one `HEAD` over `https`, public addresses only, no cookies.
 * The deadline is for the whole exchange, not an idle timer, so a site that
 * trickles bytes can't hold an agent's turn; and every probe opens its own
 * connection (`agent: false`), so it never reuses a pooled socket that was
 * opened to a private address without this lookup.
 */
const headOverHttps: FramingProbe = (url) =>
  new Promise((resolve) => {
    let settled = false;
    const settle = (headers: FramingHeaders | null): void => {
      if (settled) return;
      settled = true;
      resolve(headers);
    };
    const req = request(
      url,
      {
        method: 'HEAD',
        agent: false,
        lookup: publicOnlyLookup,
        signal: AbortSignal.timeout(EMBED_CHECK_TIMEOUT_MS),
        headers: { 'user-agent': 'DorkOS canvas embed check' },
      },
      (res) => {
        const one = (name: string): string | undefined => {
          const value = res.headers[name];
          return Array.isArray(value) ? value.join(', ') : value;
        };
        res.resume();
        settle({
          'x-frame-options': one('x-frame-options'),
          'content-security-policy': one('content-security-policy'),
        });
      }
    );
    req.on('error', () => settle(null));
    req.on('close', () => settle(null));
    req.end();
  });

/** A probe that asks nothing, so a page is never refused. */
const askNobody: FramingProbe = async () => null;

/**
 * The probe in use. It asks nobody until the server's startup turns the real
 * one on, so a test that never boots a server makes no network request.
 */
let activeProbe: FramingProbe = askNobody;

/** Turn the real check on. Called once by the server's startup. */
export function enableEmbedCheck(): void {
  activeProbe = headOverHttps;
}

/** Why a page can't be shown on a canvas: the sentence the agent reads. */
export const EMBED_REFUSED_MESSAGE =
  "That page's site doesn't let other apps show it, so the canvas would stay blank. " +
  'Share its link instead, or, to show it here, put its HTML file on the canvas by its path.';

/**
 * Whether a web address a canvas would frame refuses to be framed. `false` for
 * anything that is not a public `https` name, and whenever the site can't be
 * asked: this check only ever turns a sure blank frame into a sentence.
 *
 * @param raw - The address the document names.
 * @param probe - How to ask the site; the one in use unless a test hands its own.
 */
export async function pageRefusesEmbedding(
  raw: string,
  probe: FramingProbe = activeProbe
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) return false;
  if (url.username !== '' || url.password !== '') return false;
  const headers = await probe(url);
  return headers !== null && refusesFraming(headers);
}
