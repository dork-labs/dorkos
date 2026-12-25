/**
 * `http.stepUp` (DOR-4978, mount gap D; Security conditions 8 and 9): a capability's "Confirm
 * it's you" hold goes through the hand routes' own hold helpers, so on the REST path and on
 * `/invoke` it answers the same `428` body, holds the same statement and leaves the same audit
 * rows as a hand route calling the helper. Driven behind the real chain, a real owner and the
 * real step-up routes, through made-up capabilities and a made-up hand route for each helper.
 */
import { inspect } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { user as userTable } from '@dorkos/db';

import type { ApiEnv } from '../../http/api-chain.js';
import type { AccountIds } from '../../services/record/audit/account-ids.js';
import type { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import type { RequestFacts } from '../../http/request-facts.js';
import {
  admitsConfirm,
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import { composeRegistry, StepUpRequired } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { holdCredentialSave } from '../runtimes-http.js';
import { runFrontDoorWrite } from '../front-door-step-up.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const SECRET = 'made-up-key-0123456789';
/** What the credential statement holds, exactly as a hand credential save holds it. */
const CREDENTIAL = {
  target: 'runtime:made-up',
  input: { op: 'runtime-credential', type: 'made-up' },
  reason: 'Run made-up on the key you typed.',
};
/** What the setting statement holds, exactly as a hand front-door write holds it. */
const SETTING = {
  target: 'remote-access',
  input: { mode: 'byo' },
  reason: 'Turn on Remote Access for DorkOS.',
};

/** Every key a handler saved. */
const saved: string[] = [];

const credential = defineCapability({
  id: 'teststepup.credential',
  title: 'Save a made-up key',
  description: 'A made-up credential save behind "Confirm it’s you".',
  tier: 'act',
  area: null,
  areaNote: 'a made-up credential save',
  input: z.object({ secret: z.string().min(1) }),
  output: z.object({ ref: z.string() }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/teststepup/credential',
      stepUp: { subject: "a runtime's sign-in", kind: 'credential' },
    },
  },
  stepUpHold: { statement: () => CREDENTIAL },
  invoke: async (_deps, { secret }) => {
    saved.push(secret);
    return { ref: 'made-up-ref' };
  },
});

/** A setting hold, plain and behind the person bar. */
function setting(id: `${string}.${string}`, path: string, barred: boolean) {
  return defineCapability({
    id,
    title: 'Change a made-up setting',
    description: 'A made-up setting behind "Confirm it’s you".',
    tier: 'act',
    area: null,
    areaNote: 'a made-up setting',
    input: z.object({ mode: z.literal('byo') }),
    output: z.object({ mode: z.string() }),
    surfaces: {
      http: {
        method: 'post',
        path,
        stepUp: { subject: 'remote access', kind: 'setting' },
        ...(barred
          ? {
              audience: 'person' as const,
              callerBar: 'person' as const,
              personCopy: { code: 'operator_only' as const, subject: 'it', agent: 'Not agents.' },
            }
          : {}),
      },
    },
    stepUpHold: { action: 'remote-access.mode', statement: () => SETTING },
    invoke: async (_deps, { mode }) => ({ mode }),
  });
}
const plain = setting('teststepup.setting', '/api/teststepup/setting', false);
const barred = setting('teststepup.barred', '/api/teststepup/barred', true);

const domain = { name: 'teststepup', capabilities: [credential, plain, barred] };
const registry = composeRegistry([domain], { logger: noopLogger });

/** The hand routes: the helpers called as `routes/runtimes.ts` and `routes/remote-access.ts` do. */
const hand = new Hono<ApiEnv>();
hand.post('/credential', (c) =>
  holdCredentialSave(c, { ...CREDENTIAL, run: async () => c.json({ ref: 'made-up-ref' }) })
);
hand.post('/setting', (c) =>
  runFrontDoorWrite(c, {
    ...SETTING,
    kind: 'remote-access.mode',
    subject: 'remote access',
    run: async () => c.json({ mode: 'byo' }),
  })
);

const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: domain.capabilities,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  { path: '/api/hand', routes: hand },
]);

let audited: Array<{ action: string; outcome?: string; error?: string; summary?: string }> = [];

beforeEach(() => {
  resetHeldStepUpsForTests();
  saved.length = 0;
  audited = [];
  initAuditTrail({
    log: {
      record: (row: (typeof audited)[number]) => (audited.push(row), row),
    } as never as AuditLog,
    accounts: new Proxy({}, { get: () => () => 'made-up-actor' }) as AccountIds,
  });
});

afterAll(() => resetAuditTrail());

type Door = 'rest' | 'invoke' | 'hand';

/** Ask through one door. */
function ask(door: Door, which: 'credential' | 'setting', ingress?: 'own-tunnel') {
  const body = which === 'credential' ? { secret: SECRET } : { mode: 'byo' };
  const url =
    door === 'hand'
      ? `/api/hand/${which}`
      : door === 'rest'
        ? `/api/teststepup/${which}`
        : `/api/capabilities/teststepup.${which}/invoke`;
  return owner.call('post', url, ingress).send(body);
}

/** One full round trip: the 428 without its per-hold fields, the held statement, the rows. */
async function roundTrip(door: Door, which: 'credential' | 'setting') {
  const held = await ask(door, which);
  expect(held.status).toBe(428);
  expect(held.headers['cache-control']).toBe('no-store');
  const { heldActionId, expiresAt: _expires, ...body } = held.body as Record<string, unknown>;
  const entry = peekHeldStepUp(heldActionId as string)!;
  const {
    heldActionId: _id,
    nonce: _n,
    issuedAt: _i,
    expiresAt: _e,
    ...statement
  } = entry.statement;
  // Every request's own route row (`http.post`, its path) aside: the rows the hold itself wrote.
  const holdRows = audited.filter((row) => !row.action.startsWith('http.')).length;
  const done = await owner.confirm(heldActionId as string);
  return {
    body,
    statement,
    reason: entry.reason,
    // Nothing secret is held: the commit is a function, so the rest is all there is.
    heldJson: JSON.stringify(entry),
    holdRows,
    confirmed: { status: done.status, body: done.body },
    rows: audited
      .filter((row) => !row.action.startsWith('http.'))
      .map(({ action, outcome, error, summary }) => ({ action, outcome, error, summary })),
    routeRows: audited.filter((row) => row.action.startsWith('http.')).length,
  };
}

describe('http.stepUp composes only as the hand helpers can serve it (Security 8, 9)', () => {
  const compose = (capability: unknown) => () =>
    composeRegistry([{ name: 'teststepup', capabilities: [capability as typeof credential] }], {
      logger: noopLogger,
    });
  const http = credential.surfaces.http!;

  const refusals: Array<[string, unknown, RegExp]> = [
    [
      'not both',
      { ...credential, confirmFirst: { bar: 'front-door', kind: 'connection.credential' } },
      /not both/,
    ],
    [
      'an unknown subject',
      {
        ...credential,
        surfaces: { http: { ...http, stepUp: { subject: 'made up', kind: 'setting' } } },
      },
      /closed list/,
    ],
    [
      'a per-call subject off the closed list',
      {
        ...credential,
        surfaces: {
          http: {
            ...http,
            stepUp: { subject: 'remote access', subjects: ['made up'], kind: 'setting' },
          },
        },
      },
      /closed list/,
    ],
    [
      'per-call subjects on a credential hold',
      {
        ...credential,
        surfaces: {
          http: {
            ...http,
            stepUp: {
              subject: "a runtime's sign-in",
              subjects: ['remote access'],
              kind: 'credential',
            },
          },
        },
      },
      /holds a setting/,
    ],
    [
      'an MCP surface',
      { ...credential, surfaces: { http, mcp: { toolName: 'made_up', servers: ['external'] } } },
      /no MCP surface/,
    ],
    [
      'a credential under another subject',
      {
        ...credential,
        surfaces: { http: { ...http, stepUp: { subject: 'remote access', kind: 'credential' } } },
      },
      /runtime's sign-in/,
    ],
    [
      'a setting with no kind',
      { ...plain, stepUpHold: { statement: () => SETTING } },
      /names its step-up kind/,
    ],
    [
      'a statement without http.stepUp',
      { ...credential, surfaces: { http: { ...http, stepUp: undefined } } },
      /no http.stepUp/,
    ],
    [
      'http.stepUp without a statement',
      { ...credential, stepUpHold: undefined },
      /builds its step-up statement/,
    ],
  ];
  it.each(refusals)('refuses %s', (_name, capability, why) => {
    expect(compose(capability)).toThrow(why);
  });
});

describe.each(['credential', 'setting'] as const)('a %s hold', (which) => {
  it.each(['rest', 'invoke'] as const)(
    'through %s: the same 428, held statement and audit rows as the hand route',
    async (door) => {
      const handTrip = await roundTrip('hand', which);
      audited = [];
      const mounted = await roundTrip(door, which);
      expect(mounted.body).toEqual(handTrip.body);
      expect(mounted.body.code).toBeDefined();
      expect(mounted.statement).toEqual(handTrip.statement);
      expect(mounted.reason).toBe(handTrip.reason);
      expect(mounted.holdRows).toBe(0);
      expect(mounted.routeRows).toBe(handTrip.routeRows);
      expect(mounted.rows).toEqual(handTrip.rows);
      expect(mounted.rows.map((row) => row.action)).toEqual(['step-up.confirm']);
      expect(mounted.confirmed).toEqual(handTrip.confirmed);
      expect(mounted.heldJson).not.toContain(SECRET);
      if (which === 'credential') expect(saved).toEqual([SECRET]);
    }
  );

  it('in-process, with no confirmation, is refused and holds nothing', async () => {
    const input = which === 'credential' ? { secret: SECRET } : { mode: 'byo' };
    await expect(registry.invoke(`teststepup.${which}`, input, {})).rejects.toBeInstanceOf(
      StepUpRequired
    );
    expect(saved).toEqual([]);
  });
});

describe('the refusal an in-process caller reads (Security review, DOR-4978)', () => {
  it('never carries the key: neither JSON nor inspect shows it', async () => {
    const refused = await registry
      .invoke('teststepup.credential', { secret: SECRET }, {})
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StepUpRequired);
    expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect(inspect(refused, { depth: 10, showHidden: true })).not.toContain(SECRET);
    // What the mount holds by: the statement, with the key left out, and the input's hash.
    expect((refused as StepUpRequired).statement).toEqual(CREDENTIAL);
    expect((refused as StepUpRequired).inputHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a credential hold away from this computer (Security 9)', () => {
  it.each(['hand', 'rest', 'invoke'] as const)(
    'through %s: refuseNonLoopback answers first, and nothing is held',
    async (door) => {
      const res = await ask(door, 'credential', 'own-tunnel');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'operator_only',
        detail: 'Runtime connect actions are only available on this computer.',
      });
      expect(saved).toEqual([]);
    }
  );
});

describe('a step-up hold behind a caller bar keeps no pass (Security 8)', () => {
  /** The owner's confirming request, with `headers` added. */
  function confirming(heldId: string, headers: Record<string, string>): RequestFacts {
    const user = {
      userId: owner.db().select().from(userTable).get()!.id,
      credential: 'cookie',
      sessionId: peekHeldStepUp(heldId)!.sessionId!,
    };
    return {
      headers,
      peerAddress: '127.0.0.1',
      forwardedAddress: '127.0.0.1',
      connectionEncrypted: false,
      ingress: 'direct',
      user,
      agentIdentity: undefined,
      method: 'POST',
    } as unknown as RequestFacts;
  }

  it.each(['rest', 'invoke'] as const)(
    'through %s: another kind of caller is refused before the hold, the owner confirms',
    async (door) => {
      const url =
        door === 'rest' ? '/api/teststepup/barred' : '/api/capabilities/teststepup.barred/invoke';
      const held = await owner.call('post', url).send({ mode: 'byo' });
      expect(held.status).toBe(428);
      const heldId = held.body.heldActionId as string;
      // A key-only program: the person bar tags it `program`, never the person who asked.
      expect(admitsConfirm(heldId, confirming(heldId, { 'x-api-key': 'dork_made_up' }))).toBe(
        false
      );
      const done = await owner.confirm(heldId);
      expect(done.body).toMatchObject({ ok: true, status: 200, result: { mode: 'byo' } });
    }
  );
});
