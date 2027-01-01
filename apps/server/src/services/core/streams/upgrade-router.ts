/**
 * The server's single WebSocket upgrade entry point.
 *
 * Node emits `upgrade` on the HTTP server, not through the chain, so **no
 * chain middleware runs for an upgrade** — not the CORS policy, not the host
 * guard, and critically not the session gate. Anything an upgrade needs from
 * that stack has to be asked for explicitly, which is what a {@link UpgradeRoute}'s
 * `authorize` does.
 *
 * It is a router rather than a handler because `server.on('upgrade')` is a
 * plain EventEmitter: every listener sees every upgrade, and the previous
 * single listener (the terminal's) destroyed any socket whose path it did not
 * recognize. A second listener registered beside it would therefore have had
 * its sockets killed by the first. One router that claims by path is the only
 * arrangement in which two upgrade consumers can coexist.
 *
 * @module services/core/streams/upgrade-router
 */
import type { IncomingHttpHeaders, IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { WebSocketServer, type WebSocket } from 'ws';
import { STREAM_CLOSE_CODE_BASE } from '@dorkos/shared/stream-socket';
import {
  type BrowserOriginPolicy,
  isHostAllowed,
  isTrustedBrowserOrigin,
  parseHostname,
  parseTrustedHosts,
  getTunnelHosts,
} from '../../../lib/trusted-origins.js';
import type { ClassifierFacts } from '../../../lib/request-classifier.js';
import { getLanAccessHosts } from '../lan-access/lan-trust.js';
import { noteUpgradeAdmitted } from '../remote/ingress-mark.js';
import { env } from '../../../env.js';
import {
  authorizeStreamUpgrade,
  upgradeFacts,
  type ResolveAgentIdentity,
  type StreamUpgradeLocals,
} from './stream-upgrade-auth.js';
import { personGate } from '../person-gate/person-gate.js';
import { logger } from '../../../lib/logger.js';
import { upgradeRequestFacts, type RequestFacts } from '../../../http/request-facts.js';
import type { MainRequestAdmission } from '../lifecycle/main-request-admission.js';
import { admitHubRequest, trackHubConnection } from '../hub/hub-serving.js';

/**
 * The checks an upgrade shares with the `/api` chain's own steps, passed in by
 * the composition root (`index.ts`) so this service imports no middleware
 * (DOR-4922). Each is the chain step's own function, not a copy.
 */
export interface UpgradeGuards {
  /** Whether a request names a managed hostname without having come through the managed ingress. */
  readonly bypassesManagedIngress: (req: IncomingMessage) => boolean;
  /** Whether the Remote Access switch refuses a request with these facts (DOR-3650). */
  readonly refusedByRemoteAccessSwitch: (facts: ClassifierFacts) => boolean;
  /** Register an open stream so turning Remote Access off closes it; returns unregister. */
  readonly trackRemoteStream: (
    req: Pick<IncomingMessage, 'headers' | 'socket'>,
    close: () => void
  ) => () => void;
  /** Resolve `X-DorkOS-Agent` for the credential gate (`authorizeStreamUpgrade`). */
  readonly resolveAgentIdentity: ResolveAgentIdentity;
}

/** What a route is given to decide on an upgrade, before any socket is bound. */
export interface UpgradeAttempt {
  /** The request URL, parsed — `pathname` for routing, `searchParams` for options. */
  readonly url: URL;
  /** The upgrade request's headers, carrying credentials and `Origin`. */
  readonly headers: IncomingHttpHeaders;
  /** The route pattern's match against the pathname, for captured ids. */
  readonly match: RegExpExecArray;
  /**
   * The identity the router already resolved, which `upgradeCaller` turns into
   * the facts `resolveCaller` and the other caller policies read.
   *
   * Empty for a route whose `credential` is `bearer-of-id`.
   */
  readonly locals: StreamUpgradeLocals;
  /**
   * The upgrade's whole facts (`upgradeRequestFacts`): transport, ingress and
   * the identity in {@link UpgradeAttempt.locals}, for a policy that needs more
   * than the headers, such as the person bar on `/api/events`.
   */
  readonly facts: RequestFacts;
}

/** A route's answer: bind the socket, or refuse with an HTTP status. */
export type UpgradeDecision =
  /** Allowed — `open` runs once the handshake has completed. */
  | { readonly ok: true; readonly open: (socket: WebSocket) => void }
  /** Refused, with the status and how the client is told. */
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      /**
       * How the refusal reaches the client. Defaults to `handshake`.
       *
       * `handshake` writes the status onto the raw socket and destroys it — the
       * cheapest answer, and the right one when nothing needs to tell the
       * reasons apart.
       *
       * `close-frame` completes the handshake and immediately closes with
       * `4000 + status`, because a BROWSER cannot read the status of a failed
       * handshake at all (see {@link STREAM_CLOSE_CODE_BASE}). The durable
       * streams use it: the room stream retries a transient failure forever but
       * must stop when the server says the room is not this reader's to read,
       * and that distinction is only a status.
       */
      readonly deliver?: 'handshake' | 'close-frame';
    };

/** One claimant on the upgrade path. */
export interface UpgradeRoute {
  /** Name used in logs when this route refuses or throws. */
  readonly name: string;
  /**
   * Claims an upgrade whose pathname it matches. Patterns are tried in
   * registration order and the first match wins, so a route must not match a
   * path another route owns.
   */
  readonly pattern: RegExp;
  /**
   * How this route is authenticated — decided by the ROUTER, before `authorize`
   * runs, so that a new route cannot forget it.
   *
   * That is the whole point of it living here. When each route called the
   * credential gate itself, deleting those three calls left the entire server
   * suite green: the gate was tested, but the *wiring* of it — the part an
   * exploit uses — was not. A route now states its posture as data, and
   * `__tests__/upgrade-router.test.ts` pins that `required` really refuses.
   *
   * - `required` — must present a valid session cookie or per-user API key
   *   whenever the gate asks this request for one (`gateAccessFor`), exactly as
   *   the session gate demands of a request. The
   *   durable streams.
   * - `bearer-of-id` — authorized by holding an unguessable id minted by an
   *   already-gated route, and `authorize` checks that id itself. The terminal
   *   (ADR 260708-185521), and a hub's computer relay, whose bearer is the
   *   relay secret the linking flow minted (`services/core/hub-relay/`).
   */
  readonly credential: 'required' | 'bearer-of-id';
  /**
   * The WebSocket server that completes this route's handshake, for a route
   * whose socket needs its own limits (a smaller `maxPayload`, no
   * compression). Must be `noServer`. Defaults to the router's shared one.
   */
  readonly webSocketServer?: WebSocketServer;
  /**
   * Authorize the claimed upgrade. Every credential check a route needs lives
   * here, because none of the chain's ran (see the module doc). Returning a
   * refusal is how a route answers 401/403/404 — throwing is a bug and returns
   * an HTTP 500 while running (terminal admission takes precedence).
   */
  authorize(attempt: UpgradeAttempt): UpgradeDecision | Promise<UpgradeDecision>;
}

/**
 * What the WebSocket upgrade asks of the one origin policy.
 *
 * `allowNoOrigin` is `true` because a non-browser WebSocket client (the CLI,
 * the desktop shell, a test) sends none, and a browser is forced to send one
 * truthfully — so absence convicts nobody. `pairSameOriginWithHost` is `true`
 * because there is no middleware chain out here: an upgrade never reaches
 * `hostGuard`, so if the same-origin branch is not paired with the host
 * allowlist right here, nothing pairs it, and a DNS-rebound page satisfies
 * same-origin by construction.
 */
const UPGRADE_ORIGIN_POLICY: BrowserOriginPolicy = {
  allowNoOrigin: true,
  pairSameOriginWithHost: true,
};

/**
 * Resolve the facts the origin policy needs and ask it.
 *
 * WebSocket handshakes are NOT subject to CORS: a page on any origin can open a
 * socket to any host its user can reach, and the browser attaches that host's
 * cookies. `Origin` is the only thing separating an app tab from a page that
 * DNS-rebound onto this port. The policy itself — and why it is not a bare
 * allowlist — lives in {@link isTrustedBrowserOrigin}, the one origin policy
 * the CORS delegate and the `/mcp` mounts read too.
 *
 * @param req - The upgrade request, for its headers and its socket's encryption.
 * @param credential - The claimed route's posture, which decides whether the
 *   host pairing may stand down.
 */
function originIsTrusted(req: IncomingMessage, credential: UpgradeRoute['credential']): boolean {
  const headers = req.headers;
  // The host pairing stands down ONLY for a credential-gated route whose gate
  // asks this request for a credential, where an origin-scoped auth cookie already turns a rebound origin away.
  //
  // NOT for `DORKOS_ALLOW_INSECURE_BIND`, even though `hostGuard` stands down
  // for it. Both Docker targets set that flag, so honouring it here left the
  // origin unchecked exactly where the shipped image runs. On the terminal —
  // which is `bearer-of-id` and never reaches the credential gate — that was a
  // shell on the host for any page that rebound DNS to the published address,
  // and it was WIDER than the hard allowlist the terminal enforced before these
  // streams existed.
  //
  // And not for a `bearer-of-id` route under login either: that route skips
  // `authorizeStreamUpgrade`, so the cookie the exemption reasons about is
  // never checked and cannot be doing the work the exemption assumes.
  const hostCheckInert =
    credential === 'required' && personGate().accessFor(upgradeFacts(req)) === 'credential';

  return isTrustedBrowserOrigin(
    {
      origin: headers.origin,
      hostHeader: headers.host,
      hostAllowed: isHostAllowed({
        hostname: parseHostname(headers.host),
        trustedHosts: parseTrustedHosts(env.DORKOS_TRUSTED_HOSTS),
        tunnelHosts: getTunnelHosts(),
        lanHosts: getLanAccessHosts(),
      }),
      // eslint-disable-next-line no-restricted-syntax -- DORKOS_CORS_ORIGIN is declared in env.ts but read where used, the same way the chain reads it
      configuredOrigins: process.env.DORKOS_CORS_ORIGIN,
      // Buys exactly one thing here: an IP-literal `Host` satisfies the pairing,
      // which is what makes the shipped container reachable at its LAN address.
      // A NAME still needs `DORKOS_TRUSTED_HOSTS` — a rebound name is the one
      // thing this must never accept.
      ownsNetworkBoundary: env.DORKOS_ALLOW_INSECURE_BIND === true,
      // The upgrade's equivalent of `trust proxy: 1`, which is what lets
      // `req.protocol` see through Caddy/ngrok on the HTTP path.
      forwardedProto: Array.isArray(headers['x-forwarded-proto'])
        ? headers['x-forwarded-proto'][0]
        : headers['x-forwarded-proto'],
      // When no proxy names the scheme, the same-origin comparison defaults to
      // the connection's own encryption. The server binds plain HTTP (TLS is
      // terminated upstream), so this is always falsy in practice and the default
      // resolves to `http` — matching what the CORS layer pins on the HTTP path.
      connectionEncrypted: Boolean((req.socket as TLSSocket).encrypted),
      hostCheckInert,
    },
    UPGRADE_ORIGIN_POLICY
  );
}

/** Write a bare HTTP status onto the un-upgraded socket, then destroy it. */
function refuse(socket: Duplex, status: number, message: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  }
  socket.destroy();
}

/**
 * Attach the one `upgrade` listener this server has, serving `routes` in order.
 *
 * While running, an upgrade no route claims is destroyed silently. Terminal
 * admission refuses every new upgrade with a generic HTTP 503 before routing.
 *
 * @param server - The HTTP server to attach to.
 * @param routes - The claimants, in precedence order.
 * @param admission - The same main-listener gate the chain uses.
 * @param guards - The chain steps an upgrade asks too; see {@link UpgradeGuards}.
 */
export function attachUpgradeRouter(
  server: Server,
  routes: readonly UpgradeRoute[],
  admission: MainRequestAdmission,
  guards: UpgradeGuards
): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (admission.isClosed) {
      refuse(socket, 503, 'Service Unavailable');
      return;
    }
    // A managed hostname is served only through the managed ingress, which
    // checked the edge proof before handing the upgrade here.
    if (guards.bypassesManagedIngress(req)) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    // With Remote Access off, another device opens no stream (DOR-3650).
    if (guards.refusedByRemoteAccessSwitch(upgradeFacts(req))) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    // A hub opens a stream only through its front door, and only while it
    // serves (`services/core/hub/hub-serving.ts`).
    const hubRefusal = admitHubRequest(req);
    if (hubRefusal) {
      refuse(
        socket,
        hubRefusal.status,
        hubRefusal.status === 503 ? 'Service Unavailable' : 'Forbidden'
      );
      return;
    }
    trackHubConnection(socket);
    // The terminal's socket, and anything else the network level refuses
    // (`core/auth/sessions/network-level.ts`, through the person gate): the same list the HTTP chain reads.
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (personGate().refusesUpgradeFromNetwork(req, url.pathname)) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    // `url` above: `req.url` is origin-form (`/api/...`); the base only
    // satisfies the parser and is never read.
    const claimed = routes
      .map((route) => ({ route, match: route.pattern.exec(url.pathname) }))
      .find((candidate): candidate is { route: UpgradeRoute; match: RegExpExecArray } =>
        Boolean(candidate.match)
      );

    if (!claimed) {
      socket.destroy();
      return;
    }

    /**
     * How a refusal reaches THIS route's client.
     *
     * A credential-gated route talks to a browser, which cannot read the status
     * of a failed handshake at all — so its refusals ride a close frame. That
     * matters most for the origin refusal below: delivered at the handshake it
     * was invisible, and a refused stream simply retried five times and landed
     * in `disconnected` with nothing saying why. A loopback-only allowlist then
     * read as "the app is broken" rather than "this origin is not trusted".
     */
    const deliver = claimed.route.credential === 'required' ? 'close-frame' : 'handshake';

    /** The identity the credential gate resolved, for {@link closeWithCredential}. */
    let locals: StreamUpgradeLocals = {};
    void (async () => {
      /** Resolve the decision; every refusal path returns one rather than replying. */
      const decide = async (): Promise<UpgradeDecision> => {
        if (!originIsTrusted(req, claimed.route.credential)) {
          // The route and the reason only: never the caller's Origin or Host,
          // which a hostile page chooses and would write into the log.
          logger.warn('[ws] refused an upgrade from an untrusted Origin', {
            route: claimed.route.name,
            reason: 'origin_not_trusted',
          });
          return { ok: false, status: 403, message: 'Origin not trusted', deliver };
        }

        // The credential gate runs HERE rather than inside each route, so a new
        // route cannot forget it — see `UpgradeRoute.credential`.
        if (claimed.route.credential === 'required') {
          const auth = await authorizeStreamUpgrade(req, guards.resolveAgentIdentity);
          if (admission.isClosed) {
            return { ok: false, status: 503, message: 'Service Unavailable' };
          }
          if (!auth.ok) return { ...auth, deliver };
          locals = auth.locals;
        }

        return claimed.route.authorize({
          url,
          headers: req.headers,
          match: claimed.match,
          locals,
          facts: upgradeRequestFacts(req, locals),
        });
      };

      let decision: UpgradeDecision;
      try {
        decision = await decide();
      } catch (err) {
        logger.warn('[ws] upgrade authorization threw', {
          route: claimed.route.name,
          error: err instanceof Error ? err.message : String(err),
        });
        if (admission.isClosed) refuse(socket, 503, 'Service Unavailable');
        else refuse(socket, 500, 'Internal Server Error');
        return;
      }

      // Authorization may have yielded. Refusals that use a close frame also
      // acquire a WebSocket, so this fence precedes both acceptance branches.
      if (admission.isClosed) {
        refuse(socket, 503, 'Service Unavailable');
        return;
      }
      if (!decision.ok && (decision.deliver ?? 'handshake') === 'handshake') {
        refuse(socket, decision.status, decision.message);
        return;
      }
      // `authorize` may have awaited (a credential check hits the auth store),
      // and the client can give up inside that window. A browser sends no
      // frames before the 101, so nothing is lost by checking here rather than
      // pausing the socket for the duration.
      if (socket.destroyed) return;

      (claimed.route.webSocketServer ?? wss).handleUpgrade(req, socket, head, (ws) => {
        // Every upgraded socket handles its own errors.
        ws.on('error', () => ws.terminate());
        if (decision.ok) {
          decision.open(ws);
          closeWithCredential(ws, locals);
          // Turning Remote Access off closes a socket another device holds (DOR-3650).
          const untrack = guards.trackRemoteStream(req, () =>
            ws.close(STREAM_CLOSE_CODE_BASE + 403, 'Remote access is off')
          );
          ws.once('close', untrack);
          // Managed remote access counts it only now, past every check above.
          noteUpgradeAdmitted(req, ws);
          return;
        }
        // The close frame is the whole answer, so do not wait long for the peer.
        ws.close(STREAM_CLOSE_CODE_BASE + decision.status, decision.message);
        setTimeout(() => ws.terminate(), REFUSED_CLOSE_GRACE_MS).unref();
      });
    })();
  });
}

/** How long a refused socket stays open for its close frame to arrive. */
const REFUSED_CLOSE_GRACE_MS = 1_000;

/** Standard "service restart": a client reads it as a drop and connects again. */
const RECONNECT_CLOSE_CODE = 1012;

/**
 * Close a socket when the sign-in or API key that opened it ends (DOR-2969),
 * with the same `4401` a refused handshake gets, so the client stops and asks
 * for a sign-in rather than retrying. When only what the credential may do
 * changed, the close asks the client to connect again.
 *
 * @param ws - The open socket.
 * @param locals - The identity the credential gate resolved.
 */
function closeWithCredential(ws: WebSocket, locals: StreamUpgradeLocals): void {
  if (!locals.user) return;
  const unregister = personGate().registerWithCredential(locals.user, (reason) => {
    if (reason === 'changed') ws.close(RECONNECT_CLOSE_CODE, 'Reconnect');
    else ws.close(STREAM_CLOSE_CODE_BASE + 401, 'Signed out');
  });
  ws.once('close', unregister);
}
