/**
 * The browser renders three kinds of target, each routed differently:
 * - `external` — an arbitrary `http(s)` site, framed directly (and falling back
 *   to the system browser when the site refuses embedding).
 * - `proxy` — a `localhost`/loopback dev server. Framed on a preview origin
 *   DorkOS opens for it, and — when that origin cannot be reached but this page
 *   is open on the same machine — by its own address instead
 *   (see {@link loopbackStrategy}).
 * - `serve` — a local file within the session cwd, routed through the signed
 *   static-serve route so relative assets resolve.
 * - `room-page` — an HTML file an agent put on a room's canvas, which the
 *   server copied into the room; framed from that copy, opaque origin.
 *
 * Local files render in an opaque-origin sandbox (WITHOUT `allow-same-origin`)
 * so untrusted local HTML can never call `/api/*` as the user. External sites —
 * and a dev server, on whichever origin it ends up — keep `allow-same-origin`:
 * they live on their own origin, so it grants them nothing against the DorkOS
 * origin.
 *
 * What a person TYPES into the address bar is read by `normalizeAddressInput`
 * in `shared/lib/browser-address`, which also owns the loopback and own-address
 * checks both browsers share.
 *
 * @module features/canvas/lib/browser-url
 */
import { isRoomCanvasMediaUrl, ownPageIdOf } from '@dorkos/shared/canvas-media-url';
import { isLoopbackHost } from '@/layers/shared/lib';

/**
 * Sandbox tokens for served/proxied (untrusted, same-serving-origin) content.
 * `allow-same-origin` is intentionally ABSENT — the frame gets an opaque origin
 * and cannot reach the DorkOS session, cookies, or `/api/*`. Mirrors the
 * mcp-apps posture (`mcp-apps/lib/sandbox.ts`) for a different threat model.
 */
export const WORKBENCH_SANDBOX_ISOLATED = 'allow-scripts allow-forms allow-popups allow-modals';

/**
 * Sandbox tokens for a page an agent put on a room's canvas (DOR-5748). The
 * same opaque origin as {@link WORKBENCH_SANDBOX_ISOLATED}, plus
 * `allow-popups-to-escape-sandbox`, so a link in the page opens as an ordinary
 * tab at the link's own site, signed in as the person, the way a link in a
 * markdown document does. A frame's sandbox is the intersection of this and the
 * server's header, so both must carry it.
 */
export const ROOM_PAGE_SANDBOX = `${WORKBENCH_SANDBOX_ISOLATED} allow-popups-to-escape-sandbox`;

/**
 * Sandbox tokens for external sites, which live on their own origin. Granting
 * `allow-same-origin` lets them function normally and gives them nothing against
 * the DorkOS origin (they are cross-origin to it regardless).
 */
export const WORKBENCH_SANDBOX_EXTERNAL =
  'allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-downloads';

/** Protocols never loaded in the browser frame (script/URI-smuggling vectors). */
const BLOCKED_PROTOCOLS = new Set(['javascript:', 'data:', 'blob:']);

/** A classified browser target. */
export type BrowserTarget =
  | { mode: 'external'; url: string }
  | { mode: 'room-page'; url: string }
  | { mode: 'own-page'; pageId: string }
  | { mode: 'proxy'; hostname: string; port: number; path: string }
  | { mode: 'serve'; path: string }
  | { mode: 'blank' }
  | { mode: 'blocked' };

/** How a loopback (`proxy`) target is loaded: straight into the frame, or via the server. */
export type LoopbackStrategy = 'direct' | 'server';

/**
 * Decide how a loopback dev server should be loaded, from the hostname of the
 * page asking.
 *
 * `localhost` names whichever machine is looking at the page. So a dev server
 * can be framed by its own address only when the cockpit is open ON the machine
 * running it — the browser then resolves `localhost:5173` to the same server the
 * user started. Open the same cockpit from a phone over Tailscale and
 * `localhost` is the phone, which is running nothing.
 *
 * This is the FALLBACK, not the first choice: a preview origin works from any
 * device that can reach DorkOS and carries the DevTools shim, so it is tried
 * first. This answer only decides whether there is anything left to try when
 * that origin turns out to be unreachable — which is the case where DorkOS runs
 * in a container or behind `ssh -L` and its preview port was never forwarded.
 *
 * Either way the frame gets {@link WORKBENCH_SANDBOX_EXTERNAL}, and that is not
 * a loosening: the origin is `http://<host>:<port>`, cross-origin to the cockpit
 * and absent from the server's trusted origins, so it cannot read `/api/*`. It
 * is exactly as privileged as the same dev server open in another browser tab.
 * The one address that premise fails for is this app's own, which
 * {@link isThisAppsAddress} catches before any frame is published.
 * The `serve` path — local files on the DorkOS origin, where the untrusted-HTML
 * threat actually lives — keeps its opaque origin.
 *
 * @param pageHostname - `window.location.hostname` of the page rendering the frame.
 * @returns Whether to frame the dev server's own URL or route it via the server.
 */
export function loopbackStrategy(pageHostname: string): LoopbackStrategy {
  return isLoopbackHost(pageHostname) ? 'direct' : 'server';
}

/**
 * Put the page the user actually asked for onto the preview origin.
 *
 * The server hands back a bootstrap URL for the origin's root — `http://host:
 * 4243/?__dorkos_preview=<token>` — because the token, not the path, is what it
 * is answering about. But someone who opened `/projects/promo/edit` should land
 * there, not on the app's home page, so the logical path is spliced in and the
 * token rides along behind it. The listener checks the token, sets its cookie,
 * and redirects to the same path without it.
 *
 * @param bootstrapUrl - The URL the server minted for the preview origin.
 * @param logicalPath - The path (and query) of the target, e.g. `/some/route?a=1`.
 * @returns The URL to frame, or `null` when the bootstrap URL is unparsable.
 */
export function splicePreviewPath(bootstrapUrl: string, logicalPath: string): string | null {
  let minted: URL;
  try {
    minted = new URL(bootstrapUrl);
  } catch {
    return null;
  }
  const token = minted.searchParams.get(PREVIEW_BOOTSTRAP_PARAM);
  // Built by SETTING the components, never by resolving `logicalPath` against
  // the origin. A path is allowed to begin with `//` — `http://localhost:5178//
  // evil.example.com/x` classifies with exactly that path — and resolving one
  // would read it as protocol-relative and leave the preview origin for a host
  // of the page's choosing. The setters cannot do that.
  const target = new URL(minted.origin);
  const queryAt = logicalPath.indexOf('?');
  target.pathname = (queryAt === -1 ? logicalPath : logicalPath.slice(0, queryAt)) || '/';
  target.search = queryAt === -1 ? '' : logicalPath.slice(queryAt);
  if (token !== null) target.searchParams.set(PREVIEW_BOOTSTRAP_PARAM, token);
  return target.toString();
}

/**
 * The query parameter the preview listener reads its one-time token from, and
 * the path it answers reachability probes on. Both are duplicated from the
 * server (`services/workbench-serve/preview-listener.ts`) rather than shared,
 * because they are wire format between a browser and a plain HTTP listener that
 * has no other contract with the client.
 */
const PREVIEW_BOOTSTRAP_PARAM = '__dorkos_preview';

/** The listener's unauthenticated reachability endpoint, relative to its origin. */
export const PREVIEW_HEALTH_PATH = '/__dorkos_preview/health';

/** Default port for a URL that omits one, by protocol. */
function defaultPort(protocol: string): number {
  return protocol === 'https:' ? 443 : 80;
}

/**
 * Classify a browser navigation target into how it should be loaded.
 *
 * A string that parses as an `http(s)` URL is `proxy` when its host is loopback,
 * else `external`. A `file:` URL or any non-URL string is a local `serve` path.
 * `about:blank` is an empty page (`blank`), framed as nothing at all.
 * `javascript:`/`data:`/`blob:` URLs are `blocked`.
 *
 * @param raw - The raw URL or local path to classify.
 * @returns The classified {@link BrowserTarget}.
 */
export function classifyBrowserTarget(raw: string): BrowserTarget {
  // A page an agent put on a room's canvas, already copied into the room by the
  // server and served to members in an opaque-origin sandbox (DOR-5748). It is
  // loaded as-is: sending it through the cwd-confined file route would look for
  // it in the viewer's own folder, where it never is.
  if (isRoomCanvasMediaUrl(raw)) return { mode: 'room-page', url: raw.trim() };
  // One of this install's own published pages: only its owner gets a copy.
  const pageId = ownPageIdOf(raw);
  if (pageId !== null) return { mode: 'own-page', pageId };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    // Not a URL — treat as a local file path served from the session cwd.
    return { mode: 'serve', path: raw };
  }

  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) return { mode: 'blocked' };
  if (parsed.href === 'about:blank') return { mode: 'blank' };

  if (parsed.protocol === 'file:') {
    return { mode: 'serve', path: decodeURIComponent(parsed.pathname) };
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (isLoopbackHost(parsed.hostname)) {
      const port = parsed.port ? Number(parsed.port) : defaultPort(parsed.protocol);
      // The hostname is carried so a message about this target can name it the
      // way the user typed it — telling someone who entered `127.0.0.1:5399`
      // that nothing is listening on `localhost` invites them to doubt the
      // message rather than the port.
      return {
        mode: 'proxy',
        hostname: parsed.hostname,
        port,
        path: `${parsed.pathname}${parsed.search}`,
      };
    }
    return { mode: 'external', url: raw };
  }

  // Any other scheme (mailto:, about:, etc.) is not something we frame.
  return { mode: 'blocked' };
}
