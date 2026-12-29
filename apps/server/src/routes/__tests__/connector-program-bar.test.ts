/**
 * The `connector-program` and `connector-requester` bars (`http.callerBar`): for every kind of
 * caller, a capability declaring one answers on its REST path and on `/invoke` with the status,
 * code and sentence of a hand route that runs the same check, asked side by side, and lets the
 * same callers past. The order is pinned by callers that fail more than one step.
 */
import { Hono } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { noopLogger } from '@dorkos/shared/logger';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { personSessionRequired } from '../../services/core/auth/gate-policy.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  accountDecisionPassed,
  personBarPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { connectorProgramPassed } from '../../services/core/capabilities/context/connector-program-pass.js';
import { connectorRequesterPassed } from '../../services/core/capabilities/context/connector/connector-requester-pass.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { createServerPrincipal } from '../../services/connectors/principal/server-principal.js';
import {
  resolveReviewRequester,
  type ConnectorProgramPolicy,
} from '../../lib/http/connector-program-bar.js';
import { assertCallerBarWired } from '../capability-http.js';
import { createConnectorExecutionRoutes } from '../connector-execution.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type Caller,
  type HandRoute,
} from './bar-parity-harness.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const PRINCIPAL = createServerPrincipal({ kind: 'program', owner: OWNER, credentialId: 'key-1' });
const resolveOwner = vi.fn<ConnectorProgramPolicy['resolveOwner']>();
const mint = vi.fn<ConnectorProgramPolicy['programPrincipals']['mint']>();
const policy: ConnectorProgramPolicy = {
  resolveOwner,
  loginEnabled: personSessionRequired,
  programPrincipals: { mint },
};
beforeEach(() => {
  resolveOwner.mockReturnValue(OWNER);
  mint.mockReturnValue(PRINCIPAL);
});

const health = { migrationHealth: () => ({ status: 'ready', migrated: false }) as const };
/** The `review` check with nothing after it: every door that runs it is on the mount. */
const reviewCheck = () =>
  new Hono<ApiEnv>().post('/reviews', (c) => {
    const outcome = resolveReviewRequester(honoRequestFacts(c), policy);
    return outcome.ok ? c.json({ ran: true }) : sendProblem(c, outcome.problem);
  });
/** Running an action runs the `access` check; asking for an account change, the `review` one. */
const HAND = {
  access: {
    method: 'POST',
    mounted: 'GET',
    at: '/api/connectors',
    url: '/executions',
    routes: () => createConnectorExecutionRoutes({ ...policy, connectorRegistry: health } as never),
  },
  review: {
    method: 'POST',
    mounted: 'GET',
    at: '/api/connectors',
    url: '/reviews',
    routes: reviewCheck,
  },
  requester: { method: 'POST', at: '/api/connectors', url: '/reviews', routes: reviewCheck },
} as const satisfies Record<string, HandRoute>;

const ran = vi.fn();
const door = (which: 'access' | 'review') =>
  barredCapability(
    `testprogram.${which}`,
    'GET',
    { audience: undefined, callerBar: 'connector-program', connectorProgramDoor: which },
    ran
  );
const REQUESTER = barredCapability(
  'testprogram.requester',
  'POST',
  { audience: undefined, callerBar: 'connector-requester' },
  ran
);
const capabilities = [door('access'), door('review'), REQUESTER];
const PERSON = barredCapability('testprogram.person', 'POST', {
  callerBar: 'person',
  personCopy: { code: 'person_only', subject: 'a made-up thing', agent: 'Only a person.' },
});
const harness = barParityHarness([...capabilities, PERSON], { connectorProgram: policy });
const ask = (which: keyof typeof HAND, who: Caller) =>
  harness.ask(who, `testprogram.${which}`, HAND[which]);

const KEY = CALLERS['a verified key, login on']!;
/** Callers that present a key and something else, or a key with nothing to name it. */
const KEYS_AND_MORE: Readonly<Record<string, Caller>> = {
  'a key with an agent’s header': { ...KEY, headers: { 'X-DorkOS-Agent': 'x' } },
  'a key with an approval token': { ...KEY, headers: { 'X-DorkOS-Approval': 'a' } },
  'a key from a foreign page': { ...KEY, headers: { Origin: 'https://evil.example' } },
  'a key from the network': { ...KEY, peer: '192.168.1.20', ingress: 'lan' },
  'a key with no id': { ...KEY, user: { userId: 'user-owner', credential: 'api-key' } },
};
const SESSION_NAMING_A_KEY: Caller = {
  ...KEY,
  user: { userId: 'user-owner', credential: 'cookie', credentialId: 'key-1' },
};
const EVERYONE = Object.entries({ ...CALLERS, ...KEYS_AND_MORE });

const refusal = (status: number, code: string, detail: string) => ({ status, code, detail });
const ACCESS_KEY = refusal(401, 'unauthenticated', 'Use a verified API key to call this service.');
const REVIEW_KEY = refusal(
  401,
  'unauthenticated',
  'Use a verified API key to ask for an account change.'
);

describe('access', () => {
  it.each(EVERYONE)('%s: the hand route’s own answer, on both doors', async (_kind, who) => {
    ran.mockClear();
    const answer = await ask('access', who);
    expect(ran).toHaveBeenCalledTimes(expectParity(who, HAND.access, answer));
    // Only a verified key with an id and no agent beside it is past the bar.
    const program = who.user?.credentialId !== undefined && !who.headers?.['X-DorkOS-Agent'];
    expect(answer.hand === 'past the bar').toBe(program);
  });

  it.each([
    ['nobody', CALLERS['the app, first run']!, ACCESS_KEY],
    ['the owner’s session', CALLERS['the owner’s cookie, login on']!, ACCESS_KEY],
    ['a key with no id', KEYS_AND_MORE['a key with no id']!, ACCESS_KEY],
    ['a session that names a key', SESSION_NAMING_A_KEY, ACCESS_KEY],
    [
      'an agent first, key or not',
      KEYS_AND_MORE['a key with an agent’s header']!,
      refusal(403, 'forbidden', 'Run this with an API key, outside an agent’s chat.'),
    ],
  ])('refuses %s', async (_kind, who, refused) => {
    expect(await ask('access', who)).toEqual({ hand: refused, rest: refused, invoke: refused });
  });

  it('refuses a key whose owner or principal cannot be confirmed', async () => {
    const refused = refusal(
      401,
      'unauthenticated',
      'DorkOS couldn’t confirm this API key’s access. Use another key.'
    );
    const each = { hand: refused, rest: refused, invoke: refused };
    mint.mockReturnValue(undefined);
    expect(await ask('access', KEY)).toEqual(each);
    mint.mockReturnValue(PRINCIPAL);
    resolveOwner.mockReturnValue(undefined);
    expect(await ask('access', KEY)).toEqual(each);
  });
});

describe('review', () => {
  /** Asking for a change is a `POST`, so it wants the owner's session where this read does not. */
  const READS_WITHOUT_A_SESSION = new Set([
    CALLERS['a caller with no session, login off']!,
    CALLERS['the app’s window with no session, login off']!,
  ]);

  it.each(EVERYONE)('%s: the hand route’s check, and only a key past it', async (_kind, who) => {
    ran.mockClear();
    const { hand, rest, invoke } = await ask('review', who);
    const isKey = who.user?.credential === 'api-key';
    // The hand route takes the operator at the app too; a program's own door tells them to use a key.
    const here = hand === 'past the bar' && !isKey ? REVIEW_KEY : hand;
    expect(invoke).toEqual(here);
    expect(rest).toEqual(READS_WITHOUT_A_SESSION.has(who) ? REVIEW_KEY : here);
    const past = [rest, invoke].filter((answer) => answer === 'past the bar').length;
    expect(ran).toHaveBeenCalledTimes(past);
    if (!isKey) expect(past).toBe(0);
  });

  const machine = refusal(
    403,
    'person_only',
    'Agents and approval tokens can’t make account decisions.'
  );
  it.each([
    [
      'a foreign page before its key',
      KEYS_AND_MORE['a key from a foreign page']!,
      refusal(403, 'origin_not_allowed', 'Open this account action from the DorkOS app.'),
    ],
    ['an agent before its key', KEYS_AND_MORE['a key with an agent’s header']!, machine],
    ['an approval token before its key', KEYS_AND_MORE['a key with an approval token']!, machine],
    ['a key with no id', KEYS_AND_MORE['a key with no id']!, REVIEW_KEY],
  ])('refuses %s', async (_kind, who, refused) => {
    expect(await ask('review', who)).toEqual({ hand: refused, rest: refused, invoke: refused });
  });

  it('refuses a key whose owner is not known', async () => {
    resolveOwner.mockReturnValue(undefined);
    const refused = refusal(
      401,
      'unauthenticated',
      'DorkOS couldn’t confirm who owns this account.'
    );
    expect(await ask('review', KEY)).toEqual({ hand: refused, rest: refused, invoke: refused });
  });
});

describe('requester', () => {
  it.each(EVERYONE)('%s: the check’s own answer, on both doors', async (_kind, who) => {
    ran.mockClear();
    const answer = await ask('requester', who);
    expect(ran).toHaveBeenCalledTimes(expectParity(who, HAND.requester, answer));
  });

  it.each([
    ['a program by its key', KEY],
    ['the owner in the app', CALLERS['the owner’s cookie, login on']!],
  ])('lets %s past', async (_kind, who) => {
    const past = 'past the bar';
    expect(await ask('requester', who)).toEqual({ hand: past, rest: past, invoke: past });
  });
});

describe('below the mount', () => {
  const access = connectorProgramPassed({ door: 'access', principal: PRINCIPAL });
  const review = connectorProgramPassed({
    door: 'review',
    requester: { kind: 'program', requesterId: 'key-1', owner: OWNER },
  });
  const asked = { kind: 'program', requesterId: 'key-1', owner: OWNER } as const;
  const requester = connectorRequesterPassed(asked);
  const run = (id: keyof typeof HAND | 'person', context: object) =>
    harness.registry.invoke(`testprogram.${id}`, {}, context);

  it('is refused with no pass, a look-alike, another bar’s or the other door’s', async () => {
    const lookAlike = { door: 'access', principal: PRINCIPAL };
    const refused = { payload: { code: 'PROGRAM_KEY_REQUIRED' } };
    for (const context of [
      {},
      { connectorProgramPass: lookAlike },
      { connectorProgram: lookAlike },
      { personBar: personBarPassed('person') },
      { accountDecision: accountDecisionPassed(OWNER) },
      { connectorProgramPass: review },
    ]) {
      await expect(run('access', context)).rejects.toMatchObject(refused);
    }
    await expect(run('review', { connectorProgramPass: access })).rejects.toMatchObject(refused);
    await expect(run('access', { connectorProgramPass: access })).resolves.toEqual({ ran: true });
  });

  it('refuses the requester’s door every pass but its own', async () => {
    for (const context of [
      {},
      { connectorRequesterPass: { requester: asked } },
      { connectorRequester: asked },
      { connectorRequesterPass: review },
      { connectorProgramPass: review },
      { accountDecision: accountDecisionPassed(OWNER) },
    ]) {
      await expect(run('requester', context)).rejects.toMatchObject({
        payload: { code: 'PROGRAM_KEY_REQUIRED' },
      });
    }
    await expect(run('requester', { connectorRequesterPass: requester })).resolves.toEqual({
      ran: true,
    });
    await expect(run('review', { connectorProgramPass: requester })).rejects.toThrow();
    await expect(run('person', { connectorRequesterPass: requester })).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
  });

  it('has a pass that opens no other bar', async () => {
    await expect(run('person', { connectorProgramPass: access })).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
  });
});

describe('compose', () => {
  const compose =
    (http: Partial<HttpSurface>, extra: object = {}, surfaces: object = {}) =>
    () => {
      const made = barredCapability('testprogram.made', 'GET', { audience: undefined, ...http });
      assertNarrowDeclarations({
        ...made,
        ...extra,
        surfaces: { ...made.surfaces, ...surfaces },
      } as never);
    };
  const bar = { callerBar: 'connector-program', connectorProgramDoor: 'access' } as const;

  it('takes a read with a door from the closed list', () => {
    expect(compose(bar)).not.toThrow();
  });

  it.each([
    ['no door', compose({ callerBar: 'connector-program' })],
    ['a door off the list', compose({ ...bar, connectorProgramDoor: 'all' as never })],
    ['a door with no bar', compose({ connectorProgramDoor: 'access' })],
    ['a person audience', compose({ ...bar, audience: 'person' })],
    ['a change', compose({ ...bar, method: 'post' })],
    ['a change served as a read', compose(bar, { tier: 'act' })],
    ['an MCP tool', compose(bar, {}, { mcp: { inSession: true } })],
    ['a network mode', compose(bar, { network: 'person-held' })],
    ['a hint for agents', compose({ ...bar, agentsUse: 'made up' as never })],
    ['a confirm-first hold', compose(bar, { confirmFirst: { bar: 'front-door' } })],
    ['a step-up hold', compose({ ...bar, stepUp: {} as never })],
  ])('refuses %s', (_name, made) => {
    expect(made).toThrow(/connector-program/);
  });

  const asks = { callerBar: 'connector-requester', method: 'post' } as const;

  it('takes a request with the requester’s bar', () => {
    expect(compose(asks, { tier: 'act' })).not.toThrow();
  });

  it.each([
    ['a person audience', compose({ ...asks, audience: 'person' })],
    ['a door', compose({ ...asks, connectorProgramDoor: 'review' })],
    ['an MCP tool', compose(asks, {}, { mcp: { inSession: true } })],
    ['a network mode of its own', compose(asks, { network: 'person-held' })],
    ['a hint for agents', compose({ ...asks, agentsUse: 'made up' as never })],
    ['a confirm-first hold', compose(asks, { confirmFirst: { bar: 'front-door' } })],
    ['a step-up hold', compose({ ...asks, stepUp: {} as never })],
  ])('refuses the requester’s bar %s', (_name, made) => {
    expect(made).toThrow(/connector-/);
  });

  it.each([
    ['connector-program', capabilities[0]!],
    ['connector-requester', REQUESTER],
  ])('refuses to start with no policy for the %s bar', (bar, capability) => {
    const registry = composeRegistry([{ name: 'testprogram', capabilities: [capability] }], {
      logger: noopLogger,
    });
    expect(() => assertCallerBarWired(registry, { prechecks: {} })).toThrow(bar);
    expect(() => assertCallerBarWired(registry, { connectorProgram: policy })).not.toThrow();
  });
});
