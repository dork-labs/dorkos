/**
 * The person bar: is a person asking? The one definition behind the extension
 * and system routes that change what only a person may (`refusedNotAPerson` in
 * `routes/extensions-person-bar.ts` is its thin wrapper for a route), the mini
 * apps' `requirePerson`, and the capability mount for a capability that
 * declares `http.callerBar: 'person'` (`routes/capability-dispatch.ts`, on the
 * REST path and on `/invoke` alike). One function, so the order, the codes and
 * the sentences cannot drift between a hand route and the mount (DOR-4978).
 *
 * ## The three bars, in the order they run
 *
 * 1. **The trusted-`Origin` bar.** A browser that sends an `Origin` must send
 *    one in the SERVER's own static set (`resolveTrustedOrigins`), matched
 *    exactly. Never `isTrustedBrowserOrigin`, the repo's general origin policy:
 *    its branch that accepts an `Origin` equal to the request's own
 *    `<scheme>://<Host>` is exactly what DNS rebinding produces (the browser
 *    sends `Host: evil.example` AND `Origin: http://evil.example`, they match,
 *    and a bar built on them never runs). An expected value taken from the
 *    request cannot judge the request. This bar wants "served by DorkOS
 *    itself", so it stays on the static set: nobody unifies it onto the shared
 *    predicate for the sake of consistency. `DORKOS_CORS_ORIGIN` is not
 *    consulted either: "which sites may read my responses" is a different
 *    question from "which page may change what this server runs". The full
 *    reasoning is in `routes/extensions-person-bar.ts`.
 *
 *    The one addition: a page served at a host the operator listed in
 *    `DORKOS_TRUSTED_HOSTS`, matched exactly ({@link isTrustedHostOrigin}):
 *    the same name, never a suffix or a wildcard, over `https`, or over `http`
 *    only when the host is loopback or a private address. The list is read
 *    only from the server's own environment, and the names it adds are logged
 *    once at boot ({@link logPersonBarTrustedHosts}). It widens this bar only:
 *    an agent, an approval token, `Origin: null` and, with login on, a caller
 *    without the owner's cookie are refused from a listed host as anywhere.
 *
 *    A request with no `Origin` (curl, the CLI, the desktop shell) passes: only
 *    browsers send the header, and browsers send it on every POST and DELETE.
 *    The refusal is one fixed sentence ({@link PERSON_BAR_CROSS_SITE}) that
 *    never repeats the request's `Origin`.
 * 2. **The cookie bar.** With login on, only a browser session proves a
 *    person, so an API key alone is refused (`person_only`). With login off it
 *    allows everyone, because then nobody has a cookie.
 * 3. **The agent bar.** An agent identity or an approval token is refused in
 *    every posture.
 *
 * With login off the agent bar is the only one left, so a caller with a key
 * and no agent identity passes. That is the documented residual (DOR-505);
 * turning on Require login closes it. A refusal logs its code only: never the
 * origin, a header or a token.
 *
 * @module lib/http/person-bar
 */
import { BlockList, isIP } from 'node:net';
import { problemBody } from '@dorkos/http-kit';
import { PERSON_BAR_CROSS_SITE, type PersonBarCopy } from '@dorkos/shared/capabilities';
import type { Problem, ProblemCode } from '@dorkos/shared/problem';
import type { RequestFacts } from '../../http/request-facts.js';
import { trustedCaller } from '../../services/core/capabilities/trusted-caller.js';
import {
  operatorCookieRefusalError,
  readCallerAuthority,
  requireOperatorCookieUnderLogin,
} from '../caller-authority.js';
import { logger } from '../logger.js';
import { env } from '../../env.js';
import { isLoopbackHost, parseTrustedHosts, resolveTrustedOrigins } from '../trusted-origins.js';

export { PERSON_BAR_CROSS_SITE, type PersonBarCopy };

/** A refusal {@link assessPerson} decided on, not yet written. */
export interface PersonRefusal {
  /** The HTTP status to answer with: the problem's own `status`. */
  status: number;
  /** The problem document to answer with (`application/problem+json`). */
  body: Problem;
}

/** A refusal with a code and a sentence, its status taken from the code; logged by code. */
function refusal(code: ProblemCode, detail: string): PersonRefusal {
  logger.debug('[person-bar] refused', { code });
  const body = problemBody(code, { detail });
  return { status: body.status, body };
}

/** Private addresses (RFC 1918, IPv6 ULA) and loopback, where plain `http` may serve a listed host. */
const PRIVATE_ADDRESSES = new BlockList();
for (const [address, prefix] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(address, prefix, 'ipv4');
}
PRIVATE_ADDRESSES.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_ADDRESSES.addAddress('::1', 'ipv6');

/**
 * Whether an `Origin` is a page served at a host listed in
 * `DORKOS_TRUSTED_HOSTS`: the exact name (no suffix, no wildcard), over
 * `https`, or over `http` only at a loopback or private address.
 *
 * @param origin - The request's `Origin`, as sent.
 * @param trustedHosts - The listed names, from `parseTrustedHosts`.
 * @internal Exported for testing.
 */
export function isTrustedHostOrigin(origin: string, trustedHosts: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  // An `Origin` is a bare scheme, host and port; anything else is not one.
  if (url.origin !== origin) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!trustedHosts.includes(host)) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  if (isLoopbackHost(host)) return true;
  const family = isIP(host);
  return family !== 0 && PRIVATE_ADDRESSES.check(host, family === 4 ? 'ipv4' : 'ipv6');
}

let trustedHostsLogged = false;

/**
 * Say once, at boot, which listed hosts the person bar also accepts pages
 * from: names only.
 */
export function logPersonBarTrustedHosts(): void {
  if (trustedHostsLogged) return;
  trustedHostsLogged = true;
  const hosts = parseTrustedHosts(env.DORKOS_TRUSTED_HOSTS);
  if (hosts.length > 0) {
    logger.info('[person-bar] also accepts pages from DORKOS_TRUSTED_HOSTS', { hosts });
  }
  // A name with a port (`host:4242`, `[::1]:4242`) never equals an Origin's host.
  for (const host of hosts.filter((entry) => /^(\[[^\]]*\]|[^:]+):\d+$/.test(entry))) {
    logger.warn(
      `[person-bar] DORKOS_TRUSTED_HOSTS lists "${host}": host:4242 never matches; list the name only`
    );
  }
}

/**
 * Run the three bars without answering: the verdict, for a caller that
 * writes it itself or carries it elsewhere. An isolated extension's router
 * gets this verdict in a header, because the request it sees has the
 * person's cookie and tokens stripped (DOR-2686, spec §7).
 *
 * @param facts - The request's facts (`http/request-facts.ts`): read for
 *   `Origin`, the agent-identity and approval-token headers, and a resolved
 *   session user.
 * @param copy - What this surface says when it refuses.
 * @returns The refusal, or `null` when a person is asking.
 */
export function assessPerson(facts: RequestFacts, copy: PersonBarCopy): PersonRefusal | null {
  if (!isTrustedRequestOrigin(facts.headers.origin)) {
    return refusal(copy.code, PERSON_BAR_CROSS_SITE);
  }

  // A caller that is not a signed-in person while login is on: `person_only`,
  // whichever code the surface gives its other bars.
  const cookieRefusal = requireOperatorCookieUnderLogin(facts, copy.subject);
  if (cookieRefusal) return refusal('person_only', `${cookieRefusal.error}.`);

  if (!trustedCaller(readCallerAuthority(facts))) return refusal(copy.code, copy.agent);

  return null;
}

/**
 * The trusted-`Origin` bar's one test: no `Origin` at all, or one in the
 * server's own static set or a listed `DORKOS_TRUSTED_HOSTS` host. Both
 * {@link assessPerson} and the mount's `trustedOrigin` request fact call it,
 * so the two can never drift (DOR-4440). `Origin: null` is not trusted.
 *
 * @param origin - The request's `Origin` header, if any.
 */
export function isTrustedRequestOrigin(origin: string | undefined): boolean {
  return (
    !origin ||
    resolveTrustedOrigins().includes(origin) ||
    isTrustedHostOrigin(origin, parseTrustedHosts(env.DORKOS_TRUSTED_HOSTS))
  );
}

/**
 * Whether a browser marked the request as coming from another site's page
 * (`Sec-Fetch-Site: cross-site`). No header is a no: a tool that is not a
 * browser, or a browser that sends no such word. Never a pass by itself: only
 * {@link firstSendBar} reads it, beside the `Origin` and the person (DOR-4440).
 *
 * @param headers - The request's raw headers.
 */
export function isMarkedCrossSite(headers: RequestFacts['headers']): boolean {
  return headers['sec-fetch-site'] === 'cross-site';
}

/** Why the bar a person's first Send clears refused, or `'pass'`. */
export type FirstSendBarWord =
  'pass' | 'cross_site' | 'untrusted_origin' | 'no_session' | 'not_a_person';

/**
 * The yes/no answers {@link firstSendBar} reads, each asked only when the bar
 * reaches it: the cookie bar notes a missing person session, so it must not
 * run for a request an earlier answer already refused.
 */
export interface FirstSendBarAnswers {
  /** A browser marked the request cross-site. */
  markedCrossSite(): boolean;
  /** No `Origin`, or a trusted one ({@link isTrustedRequestOrigin}). */
  trustedOrigin(): boolean;
  /** The person's session wherever one is required (the cookie bar). */
  sessionWhereRequired(): boolean;
  /** No agent identity and no approval token (the agent bar). */
  trustedCaller(): boolean;
}

/**
 * The bar a person's first Send clears on a chat folder, in its fixed order:
 * cross-site, then `Origin`, then the person's session, then the agent bar.
 * The one helper the hand routes and the commands capability both call
 * (ADR 261125-114705, amendment 15). Each answer counts only when it is
 * exactly `true`; anything else refuses.
 *
 * @param answers - The answers, asked lazily in order.
 * @returns `'pass'`, or the first reason it refused.
 */
export function firstSendBar(answers: FirstSendBarAnswers): FirstSendBarWord {
  if (answers.markedCrossSite() !== false) return 'cross_site';
  if (answers.trustedOrigin() !== true) return 'untrusted_origin';
  if (answers.sessionWhereRequired() !== true) return 'no_session';
  if (answers.trustedCaller() !== true) return 'not_a_person';
  return 'pass';
}

/**
 * The first-Send bar's answers from a hand route's own request facts.
 *
 * @param facts - The request's facts.
 * @param subject - What the cookie bar names, as {@link PersonBarCopy.subject}.
 */
export function firstSendBarAnswersOf(facts: RequestFacts, subject: string): FirstSendBarAnswers {
  return {
    markedCrossSite: () => isMarkedCrossSite(facts.headers),
    trustedOrigin: () => isTrustedRequestOrigin(facts.headers.origin),
    sessionWhereRequired: () => requireOperatorCookieUnderLogin(facts, subject) === undefined,
    trustedCaller: () => trustedCaller(readCallerAuthority(facts)) !== undefined,
  };
}

/**
 * The refusal a first-Send bar word answers with, in the hand routes' exact
 * status, code and words; `null` for `'pass'`.
 *
 * @param word - What {@link firstSendBar} decided.
 * @param copy - What this surface says when it refuses.
 */
export function firstSendBarRefusal(
  word: FirstSendBarWord,
  copy: PersonBarCopy
): PersonRefusal | null {
  switch (word) {
    case 'pass':
      return null;
    case 'cross_site': {
      const body = problemBody('person_only', { detail: PERSON_BAR_CROSS_SITE });
      return { status: body.status, body };
    }
    case 'untrusted_origin':
      return refusal(copy.code, PERSON_BAR_CROSS_SITE);
    case 'no_session':
      return refusal('person_only', `${operatorCookieRefusalError(copy.subject)}.`);
    case 'not_a_person':
      return refusal(copy.code, copy.agent);
  }
}
