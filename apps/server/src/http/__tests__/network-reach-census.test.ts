/**
 * A route keeps its network reach when it moves onto the capability mount
 * (DOR-4978, ADR 261125-114705 decision 3; Security t2d, architect t1m).
 *
 * `../hand-routes/network-reach.baseline.json` pins, per method and path, what a
 * network caller met on each pending hand route: the central list (`list`), a
 * refusal (`refused`, which the mount answers `not_from_network`), a read
 * (`observe`), or the handler's own rules (`handler-rules`, with the rules it
 * keeps). This census works out each moved route's reach with the functions
 * the server runs (`matchNetworkRefusedRoute`, `mountRefusesNetwork`), so a move that
 * opens a refused route, or shuts a reachable one, fails here; and so does an
 * edit to the central list that would change a row's answer.
 *
 * A moved `refused` row declares no caller bar and no front-door confirm-first
 * hold, but for the `this-computer` bar (or, on the Agent browser's rows, the `local-browser`
 * bar, and on the backup removal, the `person-at-this-computer` bar, and on the first run's pick, the
 * `account-owner` bar with its place check) on a row whose handler refused every other caller itself, and the `decision-authority`
 * bar on a refused row that names it, which the mount runs after the network line. Every rule a moved `handler-rules` handler keeps names a runnable test
 * on the REST path and one on `/invoke` (`network-reach-proofs.ts`), and no
 * `handler-rules` capability has an MCP surface.
 *
 * @vitest-environment node
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import baseline from '../hand-routes/network-reach.baseline.json' with { type: 'json' };
import pendingFile from '../hand-routes/pending.json' with { type: 'json' };
import { HAND_ROUTE_ALLOWLIST } from '../hand-routes/allowlist.js';
import { honoPath, mountedCapabilities, routeKey } from '../../routes/capability-http.js';
import { mountRefusesNetwork } from '../../routes/capability-network.js';
import { matchNetworkRefusedRoute } from '../../services/core/auth/sessions/network-level.js';
import { NETWORK_MODE_CAPABILITY_IDS } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../../services/core/capabilities/capability-definition.js';
import {
  definesRunnableTest,
  requiredProofs,
  NETWORK_REACH_PROOFS,
  type NetworkHandlerRule,
} from './network-reach-proofs.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

type Reach = 'list' | 'refused' | 'observe' | 'handler-rules';

interface Row {
  readonly reach: Reach;
  readonly rules?: readonly (NetworkHandlerRule | 'none')[];
  readonly bar?:
    | 'person'
    | 'account-decision'
    | 'account-owner'
    | 'room-caller'
    | 'decision-authority'
    | 'mini-app';
  readonly movesWith?: string;
  readonly reason: string;
}

const rows = Object.entries(baseline.routes as Record<string, Row>);
/** The `handler-rules` rows whose hand route ran only the owner bar, pinned by key (DOR-4978). */
const OWNER_BAR_ROWS: ReadonlySet<string> = new Set([
  'POST /api/onboarding/welcome',
  // The agent computer's writes (DOR-4978): their rows name the account-owner bar themselves.
  'POST /api/computers',
  'PUT /api/computers/running',
  'DELETE /api/computers/running',
  'POST /api/computers/sign-in-window',
  'POST /api/computers/sessions',
  'POST /api/computers/control',
  'DELETE /api/computers/control',
  'POST /api/computers/input',
  // The DorkOS account's owner writes that take no hold: their rows name the `account-owner` bar,
  // `refuseUnlessAccountOwner`, as the hand routes ran it (`routes/cloud-owner-bar.ts`; Security).
  'DELETE /api/cloud/link-flows/current',
  'POST /api/cloud/account-link/checks',
  'DELETE /api/cloud/seats/:seatId/assignment',
  'POST /api/cloud/credits/undo-filled',
  'POST /api/cloud/credits/notices/dismiss',
  'POST /api/cloud/communities/moves/:moveId/cancel',
  // Switch now (DOR-4978): the owner's alone, as the hand route refused everyone else.
  'POST /api/sessions/:id/process/switch',
]);

/**
 * Whether a mounted route's shape (`routeKey`, parameter names erased) is one of
 * {@link OWNER_BAR_ROWS}: a parameterised row matches its own route whatever the parameter is
 * called, and never a sibling route of another shape.
 *
 * @param shape - The route's shape, as {@link routeKey} gives it.
 */
function isOwnerBarShape(shape: string): boolean {
  return [...OWNER_BAR_ROWS].some((key) => routeKey(...splitEntry(key)) === shape);
}
/**
 * The room writes whose hand route checked its body before it asked who was calling, by row key
 * (DOR-4978): the only rows a capability may serve with `roomCaller: 'after-input'` and still keep
 * the `room-caller` bar. The room's own check still answers every caller, after the body's.
 */
const AFTER_INPUT_ROOM_ROWS: ReadonlySet<string> = new Set([
  'POST /api/rooms',
  'PATCH /api/rooms/:id',
  'POST /api/rooms/:id/canvas',
  'PATCH /api/rooms/:id/canvas/:documentId',
  'POST /api/rooms/:id/canvas/:documentId/editing',
  'POST /api/rooms/:id/canvas/viewing',
  'PUT /api/rooms/:id/follow',
  'POST /api/rooms/:id/follow/view',
  'POST /api/rooms/:id/entries',
  'POST /api/rooms/:id/entries/:entryId/reactions',
  'POST /api/rooms/:id/threads',
  'POST /api/rooms/:id/members',
  'PATCH /api/rooms/:id/members/:authorId',
  'POST /api/rooms/:id/members/:authorId/reseat',
  'PATCH /api/rooms/authors/:authorId/handle',
]);
const AFTER_INPUT_ROOM_SHAPES: ReadonlySet<string> = new Set(
  [...AFTER_INPUT_ROOM_ROWS].map((key) => routeKey(...splitEntry(key)))
);

/**
 * Whether a route may keep the `room-caller` bar with this declaration: the room routes' caller
 * first, or after the input on one of {@link AFTER_INPUT_ROOM_ROWS}.
 *
 * @param shape - The route's shape (`routeKey`).
 * @param roomCaller - What its surface declares.
 */
function keepsRoomCaller(shape: string, roomCaller: HttpSurface['roomCaller']): boolean {
  if (roomCaller === 'after-input') return AFTER_INPUT_ROOM_SHAPES.has(shape);
  return roomCaller === true;
}

/**
 * The bar a moved capability keeps, as a row names it: its caller bar, or `room-caller` for one
 * that takes the room routes' own caller (`http.roomCaller`) and no caller bar (DOR-4978), so a
 * room row's bar is the room's own check, which answers a non-member 404.
 *
 * @param capability - The capability now serving the row.
 */
function declaredBar(capability: CapabilityDefinition): string | undefined {
  const http = capability.surfaces.http;
  if (http?.callerBar === undefined && keepsRoomCaller(shapeOf(capability), http?.roomCaller)) {
    return 'room-caller';
  }
  return http?.callerBar;
}
const pending = new Set(pendingFile.routes);
/**
 * The rows held by hand: until a ruled ticket lands, or for good (DOR-4978: cookies, the
 * viewer protocol, a 304 by ETag, a computer's link, an answer on the caller's own address).
 * Each keeps its signed row, unchanged.
 */
const heldByHand = new Set(
  HAND_ROUTE_ALLOWLIST.filter((entry) =>
    (
      [
        'person-bar-differs',
        'confirm-binds-at-ask',
        'cookie',
        'viewer-protocol',
        'conditional-read',
        'callback',
        'request-address',
      ] as const
    ).some((c) => c === entry.category)
  ).map((entry) => `${entry.method} ${entry.path}`)
);
const RULES: ReadonlySet<string> = new Set<NetworkHandlerRule>([
  'no-raise',
  'no-yes',
  'no-standing-yes',
  'turn-limit',
  'no-reason-on-held-deny',
  'own-sign-out-only',
  'owner-lowers',
  'no-plain-agent-rename',
]);

/**
 * The only refused rows whose capability may declare the `this-computer` bar, by row key (the signed
 * digest covers the keys, not the reasons): the load gate's actions and the shell check (DOR-4978).
 */
const THIS_COMPUTER_ROWS: ReadonlySet<string> = new Set([
  'POST /api/system/load-gate/jobs/:id/front',
  'POST /api/system/load-gate/jobs/:id/let-through',
  'POST /api/system/load-gate/jobs/:id/urgent',
  'POST /api/system/shell-check/continue',
]);

/**
 * The only refused rows whose capability may declare the `local-browser` bar, by row key: the
 * Agent browser's controls, whose hand router refused every caller not at this computer
 * `operator_only` before anything else, as the bar does (DOR-4978, mount gaps condition 1).
 */
const LOCAL_BROWSER_ROWS: ReadonlySet<string> = new Set([
  'POST /api/local-browser/profiles/:id/agents',
  'DELETE /api/local-browser/profiles/:id/agents/:agentId',
  'DELETE /api/local-browser/handoff',
  'DELETE /api/local-browser/profiles/:id',
  'DELETE /api/local-browser/sign-in-window',
  'POST /api/local-browser/disconnect',
  'POST /api/local-browser/handoff/hand-back',
  'POST /api/local-browser/history',
  'POST /api/local-browser/navigate',
  'POST /api/local-browser/pause',
  'POST /api/local-browser/profiles',
  'POST /api/local-browser/profiles/:id/forget-sign-ins',
  'POST /api/local-browser/resume',
  'POST /api/local-browser/sign-in-window',
  'POST /api/local-browser/tabs/:id/select',
  'POST /api/local-browser/take-over',
  'POST /api/local-browser/windows',
]);

/**
 * The only refused rows whose capability may declare the `person-at-this-computer` bar, by row key:
 * removing and moving a backup, whose hand routes ran the same bar before they read anything
 * (DOR-4978).
 */
const PERSON_AT_THIS_COMPUTER_ROWS: ReadonlySet<string> = new Set([
  'DELETE /api/config/backups/:name',
  'PATCH /api/config/backups/:name',
]);

/**
 * The only refused row whose capability may declare the `account-owner` bar, by row key: the first
 * run's pick, whose hand route refused every caller neither at this computer nor on an encrypted
 * connection `operator_only` before anything else, as the bar's place check does
 * (`http.accountOwnerPlace`, DOR-4978).
 */
const ACCOUNT_OWNER_PLACE_ROWS: ReadonlySet<string> = new Set(['POST /api/onboarding/first-run']);

/**
 * The only refused row whose capability may declare the `place` bar, by row key: Try again on the
 * page a sign-in ends on, whose group middleware refused every caller not at this computer
 * `operator_only` before anything else, as the bar does (DOR-4978).
 */
const PLACE_ROWS: ReadonlySet<string> = new Set(['POST /api/sign-in-landings/:id/retries']);

/**
 * The only refused row whose capability may declare the `space-owner` bar, by row key: connecting a
 * space, whose hand route ran the owner check first and then refused the network at its hold, which
 * is always asked (DOR-4978).
 */
const SPACE_OWNER_ROWS: ReadonlySet<string> = new Set(['POST /api/community-connections']);

/**
 * The only `handler-rules` row whose capability declares `lowers-power`, by row key: cancelling a
 * held action is an agent's tool too, and `handler-rules` takes no MCP surface. It has no caller
 * bar and its row keeps no rule, so the mount lets the same callers through (DOR-4978).
 */
const LOWERS_POWER_ROWS: ReadonlySet<string> = new Set(['DELETE /api/connectors/holds/:holdId']);

/** A route with every parameter filled in, as a request would name it. */
function samplePath(route: string): string {
  return route.replace(/:[A-Za-z]+(?:\{[^}]*\})?/g, 'x');
}

/** Whether the central network list refuses `METHOD /path` before routing. */
function listRefuses(entry: string): boolean {
  const [method, route] = entry.split(' ') as [string, string];
  return matchNetworkRefusedRoute(method, [samplePath(route)], false) !== undefined;
}

/** A capability's route as the baseline keys it, shape only. */
function shapeOf(capability: CapabilityDefinition): string {
  const http = capability.surfaces.http!;
  return routeKey(http.method, honoPath(http.path));
}

/** What a network caller meets on a moved route, worked out as the server does. */
function reachOf(entry: string, capability: CapabilityDefinition): Reach {
  if (listRefuses(entry)) return 'list';
  if (mountRefusesNetwork(capability)) return 'refused';
  return capability.tier === 'observe' ? 'observe' : 'handler-rules';
}

const mounted = new Map(
  mountedCapabilities().map((capability) => [shapeOf(capability), capability])
);
/** The capability now serving a baseline row, if it moved. */
const movedTo = (entry: string): CapabilityDefinition | undefined => {
  const [method, route] = entry.split(' ') as [string, string];
  return mounted.get(routeKey(method, route));
};
const moved = rows.filter(([entry]) => movedTo(entry) !== undefined);

describe('the network reach baseline', () => {
  // The 8 new agent computer rows, the 6 DorkOS account rows whose bar is now `account-owner`, the
  // 4 room control rows behind the room caller and the dead-letter removal behind the account-owner
  // bar (DOR-4978) are in the digest below, which Security signed. The three
  // permission writes' rows name the decision-authority bar they keep (DOR-4978). Row 153 puts a
  // reviewed canvas file back, which the central list still refuses (DOR-4978), row 154 is the
  // settings write, which keeps no-raise for a Files & commands stop (DOR-4978), and row 155 opens
  // a canvas document's discussion behind the room caller (DOR-4978). Rows 156 to 164 (DOR-4978)
  // are opening and changing a room, its members and handles, and talking in one, behind the same
  // room caller. The last five, forking a chat, reloading its plugins, Switch now (behind the
  // account-owner bar), going on with a chat on another account (which keeps turn-limit) and waiting
  // for the reset, are signed in the digest below. Marking a chat opened is now
  // `observe` (DOR-4978). The next three are a person's answers to a mini app, and a mini app's two
  // saves and its media link now name the mini-app bar (DOR-4978). The next four are what a mini app
  // sends, marks or starts for the person: a forward, a room reply, a read mark and a new chat
  // (DOR-4978). Eight more are following somebody's browser in a room and changing its canvas,
  // and allowing a document's route now names its person bar (DOR-4978). The last four change a
  // message that waits on a chat, and send one (DOR-4978), and one more chooses what runs on DorkOS
  // credits by default, which keeps no-raise (DOR-4978). Row 190 asks the owner to review an account
  // change, behind the connector-requester bar (DOR-4978). The next nine are the owner's agents,
  // direct messages and conduct in a space, and the last ten its rooms and what its owner decides
  // about it, all behind the space-owner bar but the spend limit, which the network never reaches
  // (DOR-4978). The last eight are the owner's space connections (DOR-4978), one of them sending a
  // space's code, with the values of the check beside it.
  it('holds its rows: 218, by reach (Security signed the first 122, and the DOR-4977 three)', () => {
    const count = (reach: Reach) => rows.filter(([, row]) => row.reach === reach).length;
    expect({
      all: rows.length,
      list: count('list'),
      refused: count('refused'),
      observe: count('observe'),
      handlerRules: count('handler-rules'),
      barred: rows.filter(([, row]) => row.bar).length,
      movesWith: rows.filter(([, row]) => row.movesWith).length,
    }).toEqual({
      all: 218,
      list: 10,
      refused: 46,
      observe: 20,
      handlerRules: 142,
      barred: 90,
      movesWith: 0,
    });
  });

  it('keeps the values Security signed under the file name network-reach (DOR-5598)', () => {
    // The digest covers each key's reach, rules, bar and movesWith, as signed in the
    // file this one renamed. Two rows moved to a new path since (DOR-4978, #5038) with
    // their values unchanged, so each is read under the path Security signed. Security
    // (t2d) signed DOR-4977's three: the pause row from list to handler-rules with
    // owner-lowers, and new rows for removing an event subscription and for writes back.
    // Then the mini app doors (DOR-4978): three answers, three writes behind the mini-app
    // bar, and a mini app's forward, thread reply, read cursor and start-work.
    // Then reporting a person in a space (DOR-3636), with the values of reporting a message.
    // Then finishing a space connection with its code, with the values of checking one.
    const signedPath: Readonly<Record<string, string>> = {
      'DELETE /api/cloud/seats/:seatId/assignment': 'POST /api/cloud/seats/:seatId/release',
      'POST /api/sign-in-landings/:id/retries': 'POST /api/sign-in-landings/:id/retry',
    };
    const signed = rows
      .map(([key, row]) => [signedPath[key] ?? key, row] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, row]) => [
        key,
        {
          reach: row.reach,
          rules: row.rules ?? null,
          bar: row.bar ?? null,
          movesWith: row.movesWith ?? null,
        },
      ]);
    expect(createHash('sha256').update(JSON.stringify(signed)).digest('hex')).toBe(
      '38db54218277e25a62f5b939ec64be4dfad790c11a64d9451d62812b5814d241'
    );
  });

  it.each(rows)('%s is well formed', (entry, row) => {
    expect(row.reason.trim()).not.toBe('');
    // A row is pending, moved or held by hand for now, never gone: a deleted route takes
    // its row with it.
    expect(pending.has(entry) || movedTo(entry) !== undefined || heldByHand.has(entry)).toBe(true);
    if (row.reach !== 'handler-rules') {
      // A refused row may name only the bar that answers after the network line (DOR-4978).
      const bar = row.reach === 'refused' && row.bar === 'decision-authority' ? undefined : row.bar;
      expect([row.rules, bar, row.movesWith]).toEqual([undefined, undefined, undefined]);
      return;
    }
    const rules = row.rules ?? [];
    // `none` stands alone; every other entry is a rule the handler keeps, once.
    if (rules.includes('none')) expect(rules).toEqual(['none']);
    else expect(rules.length > 0 && rules.every((rule) => RULES.has(rule))).toBe(true);
    expect(rules).toEqual([...new Set(rules)]);
  });

  it('agrees with the central list on every row, moved or pending', () => {
    // A `list` row is refused before routing, and no other row is.
    const disagree = rows.filter(([entry, row]) => listRefuses(entry) !== (row.reach === 'list'));
    expect(disagree.map(([entry]) => entry)).toEqual([]);
  });

  it('keeps the step-up routes hand routes, off the baseline (Security t2d term 5)', () => {
    const stepUp = HAND_ROUTE_ALLOWLIST.filter((entry) => entry.path.startsWith('/api/step-up/'));
    expect(stepUp.map((entry) => `${entry.method} ${entry.path}`).sort()).toEqual([
      'DELETE /api/step-up/:heldActionId',
      'GET /api/step-up/:heldActionId',
      'POST /api/step-up/:heldActionId/change-password',
      'POST /api/step-up/:heldActionId/password',
    ]);
    expect(stepUp.every((entry) => entry.category === 'sign-in-handshake')).toBe(true);
    expect(rows.filter(([entry]) => entry.includes(' /api/step-up/'))).toEqual([]);
    expect([...mounted.keys()].filter((shape) => shape.includes(' /api/step-up/'))).toEqual([]);
  });
});

describe('a moved route keeps its network reach', () => {
  it.each(moved)('%s', (entry, row) => {
    const capability = movedTo(entry)!;
    expect(reachOf(entry, capability)).toBe(row.reach);
    // The pass-through is declared, never inferred: a reachable act route says so.
    if (LOWERS_POWER_ROWS.has(entry)) {
      expect([row.reach, row.rules, row.bar]).toEqual(['handler-rules', ['none'], undefined]);
      expect(capability.network).toBe('lowers-power');
      expect(capability.surfaces.http?.callerBar).toBeUndefined();
    } else if (row.reach === 'handler-rules') expect(capability.network).toBe('handler-rules');
    else if (row.reach !== 'observe') expect(capability.network).toBeUndefined();
    // Nothing may answer before the network line on a refused row: it must say not_from_network.
    // Except the `this-computer` bar on the rows pinned by key in THIS_COMPUTER_ROWS, whose handler
    // refused every other caller itself: the bar refuses every network caller first, in the hand
    // route's own words (DOR-4978, Security). The reason is checked too, but the key decides.
    if (row.reach === 'refused') {
      const exempt =
        THIS_COMPUTER_ROWS.has(entry) &&
        row.reason.startsWith('This computer only: the handler refuses');
      const browser =
        LOCAL_BROWSER_ROWS.has(entry) &&
        row.reason.startsWith('This computer only: the handler refuses');
      const backup =
        PERSON_AT_THIS_COMPUTER_ROWS.has(entry) &&
        row.reason.startsWith('Backups: the handler’s own person bar refuses');
      const place =
        PLACE_ROWS.has(entry) &&
        row.reason.startsWith('This computer only: the group middleware refuses');
      const ownerHere =
        ACCOUNT_OWNER_PLACE_ROWS.has(entry) &&
        row.reason.startsWith('This computer only: the handler refuses') &&
        capability.surfaces.http?.accountOwnerPlace !== undefined;
      const bar = capability.surfaces.http?.callerBar;
      // The permission writes' bar runs after the network line, so every network caller of a
      // refused row it names still hears `not_from_network` first (`capability-dispatch.ts`).
      const afterNetwork = row.bar === 'decision-authority' && bar === 'decision-authority';
      const allowed =
        (exempt && bar === 'this-computer') ||
        (browser && bar === 'local-browser') ||
        (backup && bar === 'person-at-this-computer') ||
        (place && bar === 'place') ||
        (ownerHere && bar === 'account-owner') ||
        (SPACE_OWNER_ROWS.has(entry) && bar === 'space-owner') ||
        afterNetwork;
      expect(allowed ? undefined : bar, 'caller bar').toBeUndefined();
      expect(capability.confirmFirst?.bar, 'front-door hold').not.toBe('front-door');
    }
    // Security t2d term 4: a bar keeps its route's reach only where the row says so. The row's
    // `bar` names only the bars Security signed it with; the welcome's row says in its reason
    // that it keeps the owner bar, which is now the declared `account-owner` bar (DOR-4978).
    const bar = declaredBar(capability);
    const ownerBarRow = OWNER_BAR_ROWS.has(entry) && bar === 'account-owner';
    expect(bar === row.bar || ownerBarRow || row.reach !== 'handler-rules').toBe(true);
    // A `room-caller` row is served only by a capability that takes the room routes' caller.
    if (row.bar === 'room-caller') {
      expect(
        keepsRoomCaller(routeKey(...splitEntry(entry)), capability.surfaces.http?.roomCaller)
      ).toBe(true);
    }
  });

  it('pins the rows allowed a bar of their own to refused rows of the signed baseline', () => {
    const byKey = new Map(rows);
    const pinned = [
      ...THIS_COMPUTER_ROWS,
      ...LOCAL_BROWSER_ROWS,
      ...PERSON_AT_THIS_COMPUTER_ROWS,
      ...PLACE_ROWS,
      ...ACCOUNT_OWNER_PLACE_ROWS,
      ...SPACE_OWNER_ROWS,
    ];
    for (const key of pinned) expect(byKey.get(key)?.reach, key).toBe('refused');
  });

  it('proves every rule a moved handler keeps, on the REST path and on /invoke (term 2)', () => {
    const missing: string[] = [];
    for (const [entry, row] of moved) {
      for (const rule of requiredProofs(row.rules ?? [])) {
        const proof = NETWORK_REACH_PROOFS[entry]?.[rule];
        const file = proof && path.join(SRC, proof.file);
        const text = file && existsSync(file) ? readFileSync(file, 'utf8') : '';
        const runs = (title: string) => definesRunnableTest(text, title);
        if (!proof || proof.rest === proof.invoke || !runs(proof.rest) || !runs(proof.invoke)) {
          missing.push(`${entry} ${rule}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('asks a no-yes row to prove a no from the network still runs', () => {
    expect(requiredProofs(['no-yes', 'no-reason-on-held-deny'])).toEqual([
      'no-yes',
      'no-reason-on-held-deny',
      'deny-runs',
    ]);
    expect(requiredProofs(['none'])).toEqual([]);
    const noYes = rows.filter(([, row]) => row.rules?.includes('no-yes')).map(([entry]) => entry);
    expect(noYes.sort()).toEqual([
      'POST /api/approvals/:id/decision',
      'POST /api/connectors/reviews/:reviewRequestId/decision',
      'POST /api/extension-decisions/:id/action',
      'POST /api/extension-decisions/:id/offer',
      'POST /api/extensions/:id/decisions/:decisionId/action',
      'POST /api/sessions/:id/answers',
    ]);
  });

  it('names a proof only for a rule its row has', () => {
    const stray = Object.entries(NETWORK_REACH_PROOFS).flatMap(([entry, proofs]) => {
      const row = (baseline.routes as Record<string, Row>)[entry];
      return Object.keys(proofs)
        .filter((rule) => !requiredProofs(row?.rules ?? []).includes(rule as NetworkHandlerRule))
        .map((rule) => `${entry} ${rule}`);
    });
    expect(stray).toEqual([]);
  });
});

describe('network modes', () => {
  const declaring = composeCapabilityRegistryForDocs().capabilities.filter(
    (capability) => capability.network !== undefined
  );

  it('pins the declared modes to NETWORK_MODE_CAPABILITY_IDS exactly', () => {
    const declared = new Map(declaring.map((capability) => [capability.id, capability.network]));
    expect(declared).toEqual(new Map(NETWORK_MODE_CAPABILITY_IDS));
  });

  it('never declares a mode the central list makes dead', () => {
    const dead = declaring.filter((capability) => {
      const http = capability.surfaces.http;
      return (
        http !== undefined && listRefuses(`${http.method.toUpperCase()} ${honoPath(http.path)}`)
      );
    });
    expect(dead.map((capability) => capability.id)).toEqual([]);
  });

  it('gives no handler-rules capability an MCP surface', () => {
    const overMcp = declaring.filter(
      (capability) =>
        capability.network === 'handler-rules' && capability.surfaces.mcp !== undefined
    );
    expect(overMcp.map((capability) => capability.id)).toEqual([]);
  });

  it('declares handler-rules only on a handler-rules row, with that row’s bar', () => {
    const rowOf = new Map(rows.map(([entry, row]) => [routeKey(...splitEntry(entry)), row]));
    const strays = declaring
      .filter((capability) => capability.network === 'handler-rules')
      .filter((capability) => {
        const row = capability.surfaces.http ? rowOf.get(shapeOf(capability)) : undefined;
        const bar = declaredBar(capability);
        const ownerBarRow = isOwnerBarShape(shapeOf(capability)) && bar === 'account-owner';
        return row?.reach !== 'handler-rules' || (bar !== row.bar && !ownerBarRow);
      });
    expect(strays.map((capability) => capability.id)).toEqual([]);
  });
});

/** `METHOD /path` as its two parts. */
function splitEntry(entry: string): [string, string] {
  return entry.split(' ') as [string, string];
}

describe('the owner-bar rows match by shape', () => {
  it('matches a parameterised row to its own route, and never a sibling of another shape', () => {
    const own = routeKey('DELETE', honoPath('/api/cloud/seats/{seatId}/assignment'));
    expect(isOwnerBarShape(own)).toBe(true);
    // The same route with its parameter named otherwise is still that route.
    expect(isOwnerBarShape(routeKey('DELETE', '/api/cloud/seats/:id/assignment'))).toBe(true);
    // Siblings under the same parameter, by another method or another path, are not.
    expect(isOwnerBarShape(routeKey('POST', '/api/cloud/seats/:seatId/assign'))).toBe(false);
    expect(isOwnerBarShape(routeKey('DELETE', '/api/cloud/seats/:seatId'))).toBe(false);
    expect(isOwnerBarShape(routeKey('POST', '/api/cloud/seats/:seatId/assignment'))).toBe(false);
    expect(isOwnerBarShape(routeKey('GET', '/api/cloud/communities/moves/:moveId'))).toBe(false);
  });

  it('matches no baseline row beyond the ones it names', () => {
    const extra = rows
      .map(([entry]) => entry)
      .filter(
        (entry) => !OWNER_BAR_ROWS.has(entry) && isOwnerBarShape(routeKey(...splitEntry(entry)))
      );
    expect(extra).toEqual([]);
  });
});

describe('the room writes that check their body first', () => {
  it('are 15 routes, each served by hand or by one capability', () => {
    expect(AFTER_INPUT_ROOM_ROWS.size).toBe(15);
    expect(AFTER_INPUT_ROOM_SHAPES.size).toBe(15);
    const gone = [...AFTER_INPUT_ROOM_ROWS].filter(
      (key) => !pending.has(key) && movedTo(key) === undefined
    );
    expect(gone).toEqual([]);
  });

  it('keep the room-caller bar after the input, and no other route does', () => {
    const own = routeKey('PATCH', honoPath('/api/rooms/{roomId}'));
    expect(keepsRoomCaller(own, 'after-input')).toBe(true);
    expect(keepsRoomCaller(own, true)).toBe(true);
    expect(keepsRoomCaller(own, undefined)).toBe(false);
    for (const other of ['DELETE /api/rooms/:id/members/:authorId', 'POST /api/rooms/:id/halt']) {
      const shape = routeKey(...splitEntry(other));
      expect(keepsRoomCaller(shape, 'after-input'), other).toBe(false);
      expect(keepsRoomCaller(shape, true), other).toBe(true);
    }
  });
});

describe('a proof resolves to a runnable test', () => {
  const title = 'refuses a raise from the network on the REST path';
  it.each([
    ['a plain it', `it('${title}', async () => {});`, true],
    ['a plain test', `test("${title}", () => {});`, true],
    ['only a comment', `// it('${title}', () => {});\nit('other', () => {});`, false],
    ['a block comment', `/* it('${title}', () => {}); */`, false],
    ['a skipped test', `it.skip('${title}', () => {});`, false],
    ['a todo', `it.todo('${title}');`, false],
    ['a skipped suite', `describe.skip('x', () => { it('${title}', () => {}); });`, false],
    ['a string elsewhere', `const note = '${title}';`, false],
    ['two with the title', `it('${title}', () => {});\nit('${title}', () => {});`, false],
  ])('%s: %s', (_name, source, runs) => {
    expect(definesRunnableTest(source, title)).toBe(runs);
  });
});
