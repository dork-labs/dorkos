/**
 * The bar every write to the extensions CONFIG SECTION runs: is a person asking?
 *
 * The scope is worth stating precisely, because the obvious wider reading is
 * wrong. This is NOT "every write on the extensions router" — that router also
 * writes extension secrets and settings, which are per-extension data rather
 * than a leaf of `extensions` in `~/.dork/config.json`, and they are not covered
 * here. What this bar governs is the seven routes that move a leaf of that
 * section — a section whose every leaf is `operator-only` in
 * `config-write-policy.ts`. The rows marked (mount) are capabilities the
 * capability mount serves, running this same bar (`http.callerBar: 'person'`,
 * DOR-4978):
 *
 * | Route                                       | Writes                             |
 * | ------------------------------------------- | ---------------------------------- |
 * | `PUT …/:id/enabled` (mount)                 | `extensions.enabled` / `.disabled` |
 * | `DELETE …/:id/enabled` (mount)              | `extensions.enabled` / `.disabled` |
 * | `PUT /api/extensions/:id/run-approval`      | `extensions.approvedToRun`         |
 * | `DELETE …/:id/run-approval` (mount)         | `extensions.approvedToRun`         |
 * | `…/:id/dismiss-approval` (mount)            | `extensions.dismissedApprovals`    |
 * | `POST …/trusted-sources` (mount)            | `extensions.trustedSources`        |
 * | `DELETE …/trusted-sources` (mount)          | `extensions.trustedSources`        |
 *
 * The two trusted-source rows run it first inside the `front-door` bar
 * (`lib/http/front-door-bar.ts`), which then asks for the owner at this computer.
 *
 * The `ExtensionManager` writes those leaves straight through `configManager`,
 * as a **purpose-built writer** is licensed to (`config-write.ts` argues the
 * split, and `contributing/configuration.md` tabulates it). The bargain that
 * makes that safe is that the writer's own door carries the gate. This module
 * is that gate, once, so a friendlier route on the same router cannot become
 * the cheap way in — the DOR-467 failure shape, where enforcement sat on one
 * surface and another walked around it.
 *
 * It was two implementations until DOR-1507, and the second one was missing:
 * approve and revoke ran all three bars while enable and disable ran none, so
 * an agent could turn an extension on through a plain HTTP call that
 * `PATCH /api/config` would have refused it. The DOR-1738 tunnel route is the
 * same shape one router over, gated the same way.
 *
 * ## The three bars, in the order they run
 *
 * 1. **The trusted-`Origin` bar.** These routes are reachable by a plain
 *    cross-site `fetch`, so a browser that sends an `Origin` must send one
 *    DorkOS trusts. Without it, any page a person visits could POST through
 *    their browser — no cookie required in the default posture — and CORS does
 *    not help, since it withholds the RESPONSE while the write has already
 *    happened.
 *
 *    The allowlist is the SERVER's own static set (`resolveTrustedOrigins`), and
 *    membership is exact. These routes deliberately do NOT use
 *    `isTrustedBrowserOrigin` — the repo's single origin policy, which every
 *    other surface reads (DOR-1711) — and the reason is its branch 4: that
 *    policy accepts an `Origin` equal to the request's own
 *    `<scheme>://<Host>`, which is exactly what DNS rebinding produces. The
 *    browser sends `Host: evil.example` AND `Origin: http://evil.example`, they
 *    match, and a bar built on them never runs. An expected value taken from the
 *    request cannot judge the request.
 *
 *    That branch is safe where it lives because it is PAIRED with the host
 *    allowlist (on the MCP mounts and the socket) or backed by `hostGuard` a few
 *    handlers later (on `/api`). This bar wants something stricter than "not
 *    rebound": it wants "served by DorkOS itself", because what it governs is
 *    which code this copy of DorkOS runs and the record of a person's decision
 *    about it. So it stays on the static set, and this paragraph is here so
 *    nobody unifies it onto the shared predicate for the sake of consistency.
 *
 *    Requests with no `Origin` (curl, the CLI, the desktop shell) pass, the same
 *    allowance `validateMcpOrigin` makes for the same reason: only browsers send
 *    the header, so only browsers can be judged by it. All seven routes are
 *    POST or DELETE, and browsers have sent `Origin` on every POST and every
 *    DELETE — `fetch`, `XMLHttpRequest`, and plain form submission — for years,
 *    so a browser cannot reach that branch.
 *
 *    The cost, stated: a deployment that serves the app on an origin other than
 *    DorkOS's own port (a container published on a different host port) is
 *    refused here even though CORS lets it through. Every documented Docker
 *    invocation publishes `4242:4242`, and the tunnel origin is in the trusted
 *    set, so the shipped paths are covered. `DORKOS_CORS_ORIGIN` is NOT
 *    consulted on purpose: "which sites may read my responses" is a different
 *    question from "which page may change which code this server runs", and
 *    quietly answering the second with the first is how a convenience setting
 *    becomes an authorization one.
 *
 * 2. **The cookie bar.** With login on, prove you are a person in the app.
 *    Allows everyone while login is off, because then nobody has a cookie.
 *
 * 3. **The agent bar.** Anything presenting agent identity or an approval token
 *    is refused in every posture.
 *
 * Bars 2 and 3 are deliberately the SAME two, in the same order, that
 * `PATCH /api/config` runs for an `operator-only` path — because that is exactly
 * what these routes write. Keeping them identical is the point: one setting, one
 * bar, wherever it is written.
 *
 * ## The residual, named rather than papered over
 *
 * In the login-off posture the agent bar is the only one left, so the honest
 * guarantee is "an agent that names itself cannot change which extensions run",
 * not "only a proven person can". A caller that omits its `X-DorkOS-Agent`
 * header is trusted here, exactly as it is on `PATCH /api/config` (DOR-505's
 * documented residual). Turning on Require login closes it.
 *
 * ## Why the narrowing direction is barred too
 *
 * Turning one off and taking its yes back only ever turn code OFF, and the
 * tunnel route leaves its close ungated on exactly that reasoning. Extensions do not follow it.
 * `operator-only` is a rule about PATHS and never about values —
 * `config-write-policy.ts` says so and a drift guard pins it — so an agent may
 * not switch a person's extensions off on their behalf either. Silently
 * disabling the extension somebody's workflow depends on is not a favour.
 *
 * The bars themselves now live in `lib/http/person-bar.ts` (`assessPerson`), one
 * definition the capability mount runs too (`http.callerBar: 'person'`,
 * DOR-4978). This file keeps the thin wrapper a hand route calls.
 *
 * @module routes/extensions-person-bar
 */
import type { Context } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import { assessPerson, type PersonBarCopy } from '../lib/http/person-bar.js';
import { honoRequestFacts, type RequestFactsEnv } from '../http/request-facts.js';

/**
 * Run the three bars for a route on the Hono chain.
 *
 * @param c - The request's context: its headers, and the session user and
 *   agent the chain resolved.
 * @param copy - What this surface says when it refuses.
 * @returns The refusal to answer with, or `undefined` when a person is asking
 *   and the route may go on.
 */
export function refusedNotAPerson(
  c: Context<RequestFactsEnv>,
  copy: PersonBarCopy
): Response | undefined {
  const refused = assessPerson(honoRequestFacts(c), copy);
  return refused ? sendProblem(c, refused.body) : undefined;
}
