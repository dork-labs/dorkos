/**
 * Every served `/api` route is one of three things (ADR 261123-170830): a
 * capability the generic mount serves, a hand route on the permanent allowlist
 * (`http/hand-routes/allowlist.ts`), or a hand route still waiting to move, on
 * the pending list (`http/hand-routes/pending.json`). The pending list may only
 * shrink: a new route is a capability or an allowlisted shape, never pending.
 *
 * It reads the committed route census, which `route-census.test.ts` proves
 * equals what the real server serves, so it needs no server of its own.
 * Hono records middleware as `ALL` too, so the census cannot tell a gate from
 * a handler there: every `ALL` entry must be allowlisted or named in
 * {@link KNOWN_ALL}, which says what each one is, so a new `.all()` handler
 * cannot slip past unclassified. The `/api/test` control routes are left out
 * because only a test server mounts them.
 *
 * After moving routes onto capabilities or deleting them, drop their entries:
 *
 *   UPDATE_HAND_ROUTE_PENDING=1 pnpm vitest run apps/server/src/http/__tests__/hand-route-census.test.ts
 *
 * which only removes entries, and lower {@link PENDING_CEILING} to the new count.
 *
 * @vitest-environment node
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { HAND_ROUTE_ALLOWLIST } from '../hand-routes/allowlist.js';
import { honoPath, mountedCapabilities, routeKey } from '../../routes/capability-http.js';
import { WORK_GRAPH_READ_ROWS } from '../../services/core/capabilities/__tests__/work-graph-read-rows.js';
import type { RouteCensus } from '../route-census/census.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CENSUS = path.join(HERE, 'route-census.baseline.json');
const PENDING = path.join(HERE, '..', 'hand-routes', 'pending.json');

/**
 * How many routes may still wait to move. It may only fall: lower it in every
 * change that shrinks the pending list. A route added to the pending list fails
 * here, and a PR that raises this number needs the API lead's OK first.
 */
// +10: existing /api/computers routes the census could not see before (conditional mount); not new routes.
// 411 -> 404: the seven /api/debug reads moved to the capability mount (DOR-4978).
// 404 -> 402: the read cursor and a member's rooms moved onto the capability mount (DOR-4978).
// 402 -> 397: the load gate and the shell check moved onto the capability mount (DOR-4978).
// 397 -> 393: four room-caller routes stay hand routes, allowlisted as caller-shape-held (DOR-4978).
// 393 -> 392: DorkBot's first-run welcome moved onto the capability mount (DOR-4978).
// 392 -> 390: the docs index and lookup moved onto the capability mount (DOR-4978).
// 390 -> 388: a chat's sent-messages and limit-history reads moved onto the capability mount (DOR-4978).
// 388 -> 359: 29 routes the mount can never serve, allowlisted for good (DOR-4978).
// 359 -> 345: Relay's message reads, mailboxes, dead-letter reads and four connection doors moved onto the capability mount (DOR-4978).
// 345 -> 344: withdrawing remote access moved onto the mount, behind the front-door bar (DOR-4978).
// 344 -> 343: this install's feedback reports moved onto the capability mount (DOR-4978).
// 343 -> 342: a package source's "Check now" moved onto the capability mount (DOR-4978).
// 342 -> 339: Settings → Backups' list (behind its own bar), the spend limit and an app's price moved onto the capability mount (DOR-4978).
// 339 -> 334: agents' requests, the access preview, Undo and an app's actions moved onto the mount (DOR-4978).
// 334 -> 328: the Claude sign-in list moved onto the capability mount (DOR-4978).
// 328 -> 326: a chat and the latest chats across agents moved onto the capability mount (DOR-4978).
// 326 -> 317: the agent computer's reads and seven of its writes moved onto the mount, behind the owner bar (DOR-4978).
// 317 -> 304: the DorkOS account's organization, credits and hosted-space reads and its owner writes moved onto the capability mount (DOR-4978).
// 304 -> 301: the Agent browser's modes, profile list and stopping a share moved onto the mount, behind the local-browser bar (DOR-4978).
// 301 -> 299: a room's files status and a seat's move options moved, with the room caller (DOR-4978).
// 299 -> 294: a person's room controls (behind the room caller) and removing a group of dead letters (behind the owner bar) moved onto the mount (DOR-4978).
// 294 -> 292: an MCP server's switches and applying a reviewed grant change moved onto the mount, trying first then holding (DOR-4978).
// 292 -> 283: a room's JSON reads (the list, threads, one room, entries, sessions, files, the canvas and one document) moved onto the capability mount (DOR-4978).
// 283 -> 282: a room canvas document's review read moved onto the mount, at its own path (DOR-4978).
// 282 -> 279: the preset, the defaults and an Undo of a permission change moved onto the mount, behind the decision-authority bar (DOR-4978).
// 279 -> 278: putting a reviewed file back moved onto the mount, beside the review's read (DOR-4978).
// 278 -> 276: turning a chat connection back on (front-door step-up) and keeping credits out of a chat's project (person bar) moved onto the mount (DOR-4978).
// 276 -> 272: which Claude accounts work in which projects (four person-bar writes, a widening held behind "Confirm it's you") moved onto the mount (DOR-4978).
// 272 -> 264: remote access setup, mode and close, turning off the own tunnel, and a connection's
// notification reads and remove moved onto the mount (DOR-4978, DOR-5520).
// 264 -> 263: saving settings (`PATCH /api/config`) moved onto the mount (DOR-4978).
// 263 -> 258: a mini app's secrets list, settings, decisions, project settings and server start moved onto the mount (DOR-4978).
// 258 -> 253: testing, adding and saving a chat connection, and confirming its settings (DOR-4978).
// 253 -> 231: 22 routes for computers, mini apps, room files, chats, app keys, the marketplace and
// settings moved onto the mount (DOR-4978).
// 231 -> 215: the Agent browser's page and handoff controls, its refused new profile and its two removals moved onto the mount, behind the local-browser bar (DOR-4978).
// 215 -> 213: previewing a dev link and checking one package for an update moved onto the mount (DOR-4978).
// 213 -> 205: unlinking the DorkOS account, the instructions views, the approvals waiting, the sign-in
// checks, turning on the own tunnel, and a project's two agent-file writes (DOR-4978).
// 205 -> 200: adding and removing a package source, deciding a held-back package, keeping leftover files and unlinking a dev link (DOR-4978).
// 200 -> 195: one mailbox's inbox and removal, testing a chat route, a canvas document's discussion
// and merging a room's work (DOR-4978).
// 195 -> 186: the runtime setup screens' reads and writes, a vendor sign-in and the page a sign-in ends on (DOR-4978).
// 215 -> 209: a mini app's saved data, a person's yes to its code, the open mini app decisions in the
// Inbox and saving a chat folder moved onto the capability mount (DOR-4978).
// 186 -> 179: a mini app's settings for one project moved onto the capability mount (DOR-4978).
// 179 -> 173: a program's reads of the connected apps by its API key, and the app catalog, moved onto the mount (DOR-4978).
// 173 -> 164: opening and changing a room, its members and handles, and talking in one moved onto the mount (DOR-4978).
// 164 -> 149: 15 routes a capability can't express stay hand routes, allowlisted (DOR-4978).
// 149 -> 148: the settings read moved onto the capability mount (DOR-4978).
// 148 -> 141: a chat's canvas and cancelling its handoff moved onto the mount (DOR-4978).
// 141 -> 135: opening a terminal, a delivery's status, claiming a waiting chat, a document's page
// events and save recovery, and choosing a connection's updates (DOR-4978).
// 135 -> 126: starting, forking and moving a chat, reloading its plugins, and what its preview page
// reported moved onto the mount (DOR-4978).
// 126 -> 121: installing, updating, linking and removing a package, and applying a Shape, each answering a person and an agent differently (DOR-4978).
// 121 -> 119: making and removing a workspace, each holding only the call that carries a person's yes (DOR-4978).
// 119 -> 117: a chat's settings and its open moved onto the mount (DOR-4978).
// 117 -> 112: network access, message search, sending a report, the web chat level and the space
// sign-in addresses (DOR-4978).
// 112 -> 102: a mini app's data, screen data, secrets, settings and video links, and the answers to
// what it asks (DOR-4978).
// 102 -> 87: what a mini app forwards, its rooms, and the work it starts (DOR-4978).
// 87 -> 76: following somebody's browser in a room, changing its canvas, giving it files of its own,
// allowing a document's route, and reading a saved chat folder back (DOR-4978).
// 76 -> 69: changing, removing and sending on a waiting message, a runtime's own command, a widget
// click, an answer to what a chat waits on, and the declined hook requests (DOR-4978).
// 69 -> 68: sending a chat a message (DOR-4978).
// 68 -> 60: a backup copy, first run, a shared browser profile, a restart, the credits choice, an
// agent’s details, linking to a hub and previewing a package (DOR-4978).
// 60 -> 49: saving and trying a runtime's key, and five connected-app changes (DOR-4978).
// 49 -> 36: the owner's agents, direct messages and conduct in a space (DOR-4978).
// 36 -> 13: a space's rooms, their messages, members and read marker, stopping agents there, and
// what its owner decides about it, behind the space owner's bar (DOR-4978).
// 13 -> 1: the owner's space connections (DOR-4978).
const PENDING_CEILING = 1;

/** The gate that holds extension requests until the first extension scan is done. */
const WAITS_FOR_EXTENSIONS = 'middleware: waits for the first extension scan';

/** The gate that says the marketplace is off once the first extension scan failed. */
const MARKETPLACE_OFF_LATER = 'middleware: the marketplace is off once the first scan failed';

/**
 * The census's `ALL` entries that are neither allowlisted nor capabilities, each
 * with what it is. Add one only for middleware (a gate that calls `next`); a
 * new `.all()` handler is a capability or an allowlisted shape instead.
 */
// Every entry comes from a `use(...)` call (a gate or a body reader that calls
// `next`) but three kinds of `.all()` handler: the two `/api/ext` routers, and
// the catch-all 404s of canvas docs and feedback. The other `.all()` handlers
// (`/api/auth/*`, `/api/docs`, the media route) are allowlisted.
const KNOWN_ALL: Readonly<Record<string, string>> = {
  'ALL /api/admin/*': 'middleware (`use`) in front of the group',
  'ALL /api/browser-viewers/*': 'middleware (`use`) in front of the group',
  'ALL /api/canvas/docs/*': "the group's catch-all 404 (`all('*')`), plus its body rule",
  'ALL /api/cloud/communities/*': 'middleware (`use`) in front of the group',
  'ALL /api/communities/*': "middleware: the remote spaces' experiment gate",
  'ALL /api/community-connections/*': "middleware: the space connections' experiment gate",
  'ALL /api/computers/*': 'middleware (`use`) in front of the group',
  'ALL /api/connectors/*': 'middleware (`use`) in front of the group',
  'ALL /api/connectors/connections/:connectionId/events':
    'middleware (`use`) in front of the group',
  'ALL /api/connectors/connections/:connectionId/events/*':
    'middleware (`use`) in front of the group',
  'ALL /api/connectors/mini-app-access': WAITS_FOR_EXTENSIONS,
  'ALL /api/connectors/mini-app-access/*': WAITS_FOR_EXTENSIONS,
  'ALL /api/devices/*': 'middleware (`use`) in front of the group',
  'ALL /api/ext/*': WAITS_FOR_EXTENSIONS,
  'ALL /api/ext/:id': "an app's own server routes, which the app declares and serves",
  'ALL /api/ext/:id/*': "an app's own server routes, which the app declares and serves",
  'ALL /api/extension-decisions': WAITS_FOR_EXTENSIONS,
  'ALL /api/extension-decisions/*': WAITS_FOR_EXTENSIONS,
  'ALL /api/extension-frame': WAITS_FOR_EXTENSIONS,
  'ALL /api/extension-frame/*': WAITS_FOR_EXTENSIONS,
  'ALL /api/extensions': WAITS_FOR_EXTENSIONS,
  'ALL /api/extensions/*': WAITS_FOR_EXTENSIONS,
  'ALL /api/feedback/*': "the group's catch-all 404 (`all('*')`), plus its body rule",
  'ALL /api/hub/computers/*': 'middleware (`use`) in front of the group',
  'ALL /api/local-browser/*': 'middleware (`use`) in front of the group',
  'ALL /api/marketplace': MARKETPLACE_OFF_LATER,
  'ALL /api/marketplace/*': MARKETPLACE_OFF_LATER,
  'ALL /api/owner-factors/*': 'middleware (`use`) in front of the group',
  'ALL /api/person-session/*': 'middleware (`use`) in front of the group',
  'ALL /api/runtime-control/starts/*': 'middleware: the lease id must come from the path',
  'ALL /api/session-locations/*': 'middleware (`use`) in front of the group',
  'ALL /api/sessions/:id/*': 'middleware (`use`) in front of the group',
  'ALL /api/sign-in-landings/*': 'middleware (`use`) in front of the group',
  'ALL /api/step-up/*': 'middleware (`use`) in front of the group',
  'ALL /api/tasks': 'middleware: asks for the person before a task write',
  'ALL /api/tasks/*': 'middleware: asks for the person before a task write',
};

interface PendingFile {
  readonly $comment: string;
  readonly routes: readonly string[];
}

const census = (JSON.parse(readFileSync(CENSUS, 'utf8')) as RouteCensus).routes;
const pendingFile = JSON.parse(readFileSync(PENDING, 'utf8')) as PendingFile;
const pending = pendingFile.routes;

/** The `/api` routes this census classifies: everything but test-only routes and known `ALL` entries. */
const served = census.filter((entry) => {
  const route = entry.split(' ')[1]!;
  return route.startsWith('/api/') && !route.startsWith('/api/test/') && !(entry in KNOWN_ALL);
});

const capabilityShapes = new Set(
  mountedCapabilities().map((capability) => {
    const http = capability.surfaces.http!;
    return routeKey(http.method, honoPath(http.path));
  })
);
const allowlisted = new Set(HAND_ROUTE_ALLOWLIST.map((entry) => `${entry.method} ${entry.path}`));

/** Whether the mount serves this census entry. */
function isCapability(entry: string): boolean {
  const [method, route] = entry.split(' ') as [string, string];
  return capabilityShapes.has(routeKey(method, route));
}

describe('hand route census', () => {
  it('classifies every served /api route as a capability, allowlisted or pending', () => {
    // An empty census classifies nothing and passes nothing.
    expect(served.length).toBeGreaterThan(100);
    const waiting = new Set(pending);
    const unclassified = served.filter(
      (entry) => !isCapability(entry) && !allowlisted.has(entry) && !waiting.has(entry)
    );
    expect(
      unclassified,
      'Serve a new route as a capability `http` surface, or allowlist its shape with a reason.'
    ).toEqual([]);
  });

  it('keeps the pending list sorted, unique and only routes still served by hand', () => {
    if (process.env.UPDATE_HAND_ROUTE_PENDING === '1') {
      const still = new Set(
        served.filter((entry) => !isCapability(entry) && !allowlisted.has(entry))
      );
      const routes = pending.filter((entry) => still.has(entry));
      writeFileSync(PENDING, `${JSON.stringify({ ...pendingFile, routes }, null, 2)}\n`);
      return;
    }
    expect(pending).toEqual([...new Set(pending)].sort());
    const servedSet = new Set(served);
    expect(
      pending.filter((entry) => !servedSet.has(entry)),
      'no longer served'
    ).toEqual([]);
    expect(pending.filter(isCapability), 'now a capability').toEqual([]);
    expect(
      pending.filter((entry) => allowlisted.has(entry)),
      'now allowlisted'
    ).toEqual([]);
  });

  it('names only ALL entries the census still has', () => {
    const censusSet = new Set(census);
    expect(Object.keys(KNOWN_ALL).filter((entry) => !censusSet.has(entry))).toEqual([]);
    expect(Object.keys(KNOWN_ALL).filter((entry) => allowlisted.has(entry))).toEqual([]);
  });

  it('only shrinks the pending list', () => {
    expect(pending.length).toBeLessThanOrEqual(PENDING_CEILING);
  });

  it('allowlists only served routes, each once, with a reason', () => {
    const censusSet = new Set(census);
    const entries = HAND_ROUTE_ALLOWLIST.map((entry) => `${entry.method} ${entry.path}`);
    expect(
      entries.filter((entry) => !censusSet.has(entry)),
      'no longer served'
    ).toEqual([]);
    expect(entries).toEqual([...new Set(entries)]);
    expect(entries.filter(isCapability), 'now a capability').toEqual([]);
    for (const entry of HAND_ROUTE_ALLOWLIST) expect(entry.reason.trim()).not.toBe('');
  });

  // Security's ruling R15 (DOR-4978): two exact paths of the owner's ceremonies, never a prefix;
  // both stay hand routes, so their handlers and throttles are unchanged.
  it('allowlists the R15 ceremony steps by their exact paths', () => {
    const r15 = ['/api/owner-factors/', '/api/session-relay/'];
    const steps = HAND_ROUTE_ALLOWLIST.filter(
      (entry) =>
        entry.category === 'sign-in-handshake' &&
        r15.some((prefix) => entry.path.startsWith(prefix))
    ).map((entry) => `${entry.method} ${entry.path}`);
    expect(steps.sort()).toEqual([
      'POST /api/owner-factors/passkeys/options',
      'POST /api/session-relay/passkeys/options',
      'POST /api/session-relay/passkeys/registrations',
      'POST /api/session-relay/resume',
    ]);
    expect(steps.filter((step) => /[*:]/.test(step))).toEqual([]);
    for (const step of steps) expect(census).toContain(step);
  });

  // DOR-4973: the work graph's reads are served by the mount from their one
  // declaration, never by a hand route kept beside it.
  it.each(WORK_GRAPH_READ_ROWS)('serves $id from the mount, not by hand', (row) => {
    const entry = `GET ${honoPath(row.path)}`;
    expect(census).toContain(entry);
    // `mountedCapabilities` leaves out the hand-served ones, and the tests above
    // keep a mounted shape off the pending list and the allowlist.
    expect(
      mountedCapabilities().find((capability) => capability.id === row.id)?.surfaces.http
    ).toMatchObject({ method: 'get', path: row.path });
  });
});
