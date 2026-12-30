/**
 * A front-door hold that runs what its sheet was bound to (`runsBound`, DOR-5540): the confirmed
 * call gets the ask's own `bound`, never a second reading of the input. Driven behind the real
 * chain, a real owner and the real step-up routes, on both doors (the REST path and `/invoke`),
 * through a made-up capability that joins the reviewed confirm-first list for this file only.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { ACCOUNT_DECISION_OWNER_ONLY } from '@dorkos/shared/capabilities';
import { user as userTable } from '@dorkos/db';
import { z } from 'zod';

import type { RequestFacts } from '../../http/request-facts.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { configManager } from '../../services/core/config-manager.js';
import type { AccountIds } from '../../services/record/audit/account-ids.js';
import type { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import {
  admitsConfirm,
  peekHeldStepUp,
  resetHeldStepUpsForTests,
} from '../../services/core/auth/step-up/step-up-holds.js';
import {
  composeRegistry,
  personConfirmed,
  type CapabilityHandlerContext,
  type ConfirmFirstBar,
} from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { requireConfirmation } from '../../services/core/capabilities/declarations/confirm-first.js';
import { CONFIRM_FIRST_CAPABILITY_IDS } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const Bound = z.strictObject({
  op: z.literal('open'),
  app: z.string(),
  back: z.strictObject({ to: z.string() }).optional(),
});

/** Where the server would send the person back to now: what moves while a sheet is open. */
let served: string | undefined;
/** What the sheet binds, when a test wants something other than the usual. */
let bindInstead: (() => unknown) | undefined;
/** The object the last sheet bound, still reachable by the code that built it. */
let builtBack: { to: string } | undefined;
const ran: Array<{ bound: unknown; confirmed: boolean; ownerId: string | undefined }> = [];

const made = defineCapability({
  id: 'testbound.open',
  title: 'Made-up open',
  description: 'A made-up write that runs what its sheet was bound to.',
  tier: 'act',
  area: null,
  areaNote: 'a made-up person-only write',
  input: z.object({ app: z.string(), yes: z.boolean() }),
  output: z.object({ did: z.string() }),
  confirmFirst: {
    bar: 'front-door',
    kind: 'connection.grant',
    subject: 'made-up things',
    runsBound: Bound,
    when: (input: { yes: boolean }) => input.yes,
    sheet: (_deps: unknown, input: { app: string }) => {
      builtBack = served === undefined ? undefined : { to: served };
      return {
        target: input.app,
        reason: 'Open the made-up thing.',
        bound: bindInstead
          ? bindInstead()
          : { op: 'open', app: input.app, ...(builtBack ? { back: builtBack } : {}) },
      };
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/testbound/open',
      audience: 'person',
      callerBar: 'account-decision',
      ownerOnly: ACCOUNT_DECISION_OWNER_ONLY[0],
    },
  },
  invoke: async (_deps, input, context) => {
    const owner = context.ownerAuthority as unknown as { userId?: string } | undefined;
    ran.push({
      bound: context.bound,
      confirmed: context.personConfirmedIt === true,
      ownerId: owner?.userId,
    });
    if (!input.yes) return { did: 'nothing to open' };
    const bound = context.bound as z.infer<typeof Bound>;
    return { did: `${bound.app} back to ${bound.back?.to ?? 'nowhere'}` };
  },
});

const listed = CONFIRM_FIRST_CAPABILITY_IDS as Map<string, ConfirmFirstBar>;
listed.set(made.id, 'front-door');

/** Whether the account-decision bar can find the owner on a request. */
let ownerFound = true;
/** The person at this computer, on a DorkOS with no owner account yet. */
let localOwner: { kind: 'local' } | undefined;
const resolveOwner = (who: RequestUser | undefined) =>
  (who && ownerFound ? { kind: 'user', userId: who.userId } : localOwner) as never;
const ports = { accountDecision: { resolveOwner, loginEnabled: () => !localOwner } };

const owner = frontDoorStepUpHarness(() => {
  const domain = { name: 'testbound', capabilities: [made] };
  const registry = composeRegistry([domain], { logger: noopLogger });
  const routes = createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: domain.capabilities,
    ports,
  });
  return [
    { path: '/', routes },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
  ];
});

let audited: Array<{ action: string; outcome?: string; error?: string }> = [];

beforeEach(() => {
  resetHeldStepUpsForTests();
  served = 'http://localhost:4242/one';
  bindInstead = undefined;
  ownerFound = true;
  ran.length = 0;
  audited = [];
  initAuditTrail({
    log: {
      record: (row: (typeof audited)[number]) => (audited.push(row), row),
    } as never as AuditLog,
    accounts: new Proxy({}, { get: () => () => 'made-up-actor' }) as AccountIds,
  });
});

afterAll(() => {
  listed.delete(made.id);
  resetAuditTrail();
});

const REST = '/api/testbound/open';
const INVOKE = `/api/capabilities/${made.id}/invoke`;
const send = (url: string, yes = true) => owner.call('post', url).send({ app: 'calendar', yes });
const confirmedRows = () =>
  audited.filter((row) => row.action === 'capability.confirm-first.confirmed');

describe.each([
  ['the REST path', REST],
  ['/invoke', INVOKE],
])('a hold that runs what it was bound to, through %s', (_door, url) => {
  it('runs what the person was asked about, whatever the server would work out now', async () => {
    const asked = await send(url);
    expect(asked.status).toBe(428);
    expect(JSON.stringify(asked.body)).not.toContain('localhost:4242/one');
    // The way back moves, and so does the very object the sheet was built from.
    served = 'http://localhost:4242/two';
    builtBack!.to = 'http://localhost:4242/three';

    const done = await owner.confirm(asked.body.heldActionId);

    expect(done.body).toMatchObject({
      ok: true,
      result: { did: 'calendar back to http://localhost:4242/one' },
    });
    expect(ran).toHaveLength(1);
    const { bound } = ran[0]!;
    expect(Object.isFrozen(bound)).toBe(true);
    expect(Object.isFrozen((bound as z.infer<typeof Bound>).back)).toBe(true);
    // The confirm's own owner, and one row that says it ran.
    expect(ran[0]!.ownerId).toBe(owner.db().select().from(userTable).get()!.id);
    expect(confirmedRows().map((row) => row.outcome)).toEqual(['ok']);
  });

  it('refuses a confirm that came in another way, and still runs one that comes the same way', async () => {
    const { heldActionId } = (await send(url)).body as { heldActionId: string };
    const facts = {
      headers: {},
      peerAddress: '127.0.0.1',
      forwardedAddress: '127.0.0.1',
      connectionEncrypted: false,
      ingress: 'own-tunnel',
      user: {
        userId: owner.db().select().from(userTable).get()!.id,
        credential: 'cookie',
        sessionId: peekHeldStepUp(heldActionId)!.sessionId!,
      },
      agentIdentity: undefined,
      method: 'POST',
    } as unknown as RequestFacts;
    expect(admitsConfirm(heldActionId, facts)).toBe(false);
    expect(confirmedRows().map((row) => row.error)).toEqual(['not-admitted-ingress']);
    expect(ran).toHaveLength(0);
    expect((await owner.confirm(heldActionId)).body).toMatchObject({ ok: true });
  });

  it('runs nothing when the confirming request finds no owner', async () => {
    const { heldActionId } = (await send(url)).body as { heldActionId: string };
    ownerFound = false;
    expect((await owner.confirm(heldActionId)).status).toBe(404);
    expect(ran).toHaveLength(0);
    expect(confirmedRows().filter((row) => row.outcome === 'ok')).toEqual([]);
  });

  it('runs a call the hold lets through at once, with no bound', async () => {
    const res = await send(url, false);
    expect(res.status).toBe(200);
    expect(ran).toEqual([expect.objectContaining({ bound: undefined, confirmed: false })]);
  });

  it.each([
    ['an unknown key', () => ({ op: 'open', app: 'calendar', extra: 'made-up-value' })],
    ['a wrong shape', () => ({ op: 'open', app: { name: 'made-up-value' } })],
    ['something that cannot be copied', () => ({ op: 'open', app: () => 'made-up-value' })],
    ['nothing', () => undefined],
  ])('answers a plain 500 and holds nothing when bound is %s', async (_what, build) => {
    bindInstead = build;
    const res = await send(url);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('internal_error');
    expect(res.body.heldActionId).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('made-up-value');
    expect(ran).toHaveLength(0);
  });
});

describe('the registry’s half', () => {
  const input = { app: 'calendar', yes: true };
  const deps = { logger: noopLogger };
  const call = (capability: Parameters<typeof requireConfirmation>[0], confirmed: unknown) => {
    const context = {} as CapabilityHandlerContext;
    return { context, done: requireConfirmation(capability, input, confirmed, deps, context) };
  };

  it('runs nothing on a confirmation that carries no bound', async () => {
    const { context, done } = call(made, personConfirmed(made.id, input));
    await expect(done).rejects.toMatchObject({ payload: { code: 'CONFIRM_FIRST' } });
    expect(context).toEqual({});
  });

  it('says nothing of the value when its schema would change it', async () => {
    const changed = {
      ...made,
      confirmFirst: { ...made.confirmFirst!, runsBound: Bound.extend({ app: z.string().trim() }) },
    } as typeof made;
    bindInstead = () => ({ op: 'open', app: ' made-up-value ' });
    const error = await call(changed, undefined).done.catch((err: unknown) => err as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(z.ZodError);
    expect(`${(error as Error).stack} ${String((error as Error).cause)}`).not.toContain(
      'made-up-value'
    );
  });

  it('hands over the bound and the sealed state together', async () => {
    const bound = { op: 'open', app: 'calendar' };
    const { context, done } = call(made, personConfirmed(made.id, input, 'sealed', bound));
    await done;
    expect(context).toEqual({ personConfirmedIt: true, heldState: 'sealed', bound });
  });

  it('refuses runsBound on a hold with no sheet', () => {
    const { callerBar: _bar, ownerOnly: _words, ...http } = made.surfaces.http!;
    const other = {
      ...made,
      confirmFirst: { ...made.confirmFirst!, bar: 'account-owner' },
      surfaces: { http },
    } as unknown as typeof made;
    expect(() =>
      composeRegistry([{ name: 'testbound', capabilities: [other] }], { logger: noopLogger })
    ).toThrow(/runs what its sheet was bound to, so it has the front-door hold/);
  });
});

// Last in the file: it takes the owner away for good.
describe('a DorkOS with no owner yet', () => {
  it.each([REST, INVOKE])('runs at once, with the bound it just built, on %s', async (url) => {
    configManager.set('auth', { ...configManager.get('auth'), enabled: false });
    owner.db().delete(userTable).run();
    localOwner = { kind: 'local' };

    const res = await send(url).set('Cookie', '');

    expect(res.body).toMatchObject(
      url === REST ? { did: 'calendar back to http://localhost:4242/one' } : {}
    );
    expect(res.status).toBe(200);
    expect(ran.map((run) => run.bound)).toEqual([
      { op: 'open', app: 'calendar', back: { to: 'http://localhost:4242/one' } },
    ]);
    expect(confirmedRows()).toEqual([]);
  });
});
