/**
 * `http.callerFacts` for who is at the app: each answer is the hand route's own, for every kind of
 * caller on both doors, and a person missing only their session is still asked for it.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { askForPersonBeforeChat, personOnlyModeChange } from '../../http/person-session-refusal.js';
import { isPersonAtTheApp } from '../../lib/caller-authority.js';
import {
  CapabilityToolError,
  composeRegistry,
  type CapabilityDefinition,
} from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { sessionLauncherOf } from '../session-launcher.js';
import { personChatCallerOf } from '../session-person-birth.js';
import { probe } from './mount-piece-harness.js';
import { CALLER_ROWS, callerFactsHarness } from './caller-facts-harness.js';

const { install, answers } = callerFactsHarness(
  ['personAtTheApp', 'launcher', 'personChat'],
  ({ personAtTheApp, launcher, personChat }) => ({
    personAtTheApp,
    launcher,
    refusal: personChat!.refusal(),
    ownerKey: personChat!.ownerKey(),
  }),
  (facts) => {
    const chat = personChatCallerOf(facts);
    return {
      personAtTheApp: isPersonAtTheApp(facts),
      launcher: sessionLauncherOf(facts),
      refusal: chat.refusal(),
      ownerKey: chat.ownerKey(),
    };
  },
  'post'
);

describe('http.callerFacts, the person at the app', () => {
  it.each(CALLER_ROWS.filter(({ kind }) => kind !== 'network'))(
    '$kind with $headers reads as on the hand routes',
    async (row) => {
      const [hand, rest, invoke] = await answers(row);
      expect(rest).toEqual(hand);
      expect(invoke).toEqual(hand);
    }
  );

  it('refuses to build a mount for the first-Send bar on a read, which it answers another way', () => {
    const http = { method: 'get', path: '/api/probe-bad', callerFacts: ['personChat'] } as const;
    const capabilities = [probe('probe.bad', http)];
    expect(() => createCapabilityHttpRoutes({ registry: () => undefined, capabilities })).toThrow(
      /so it is a write/
    );
  });

  it('never calls an agent, a key or an unverified token the person', async () => {
    for (const kind of ['verified agent', 'program key', 'unverified token'] as const) {
      const [, rest, invoke] = await answers({ kind, headers: { 'X-Client-Id': 'window-1' } });
      for (const { told } of [rest!, invoke!]) {
        expect(told.personAtTheApp).toBe(false);
        expect(told.launcher.kind).not.toBe('person');
        expect(told.refusal).not.toBeNull();
      }
    }
  });
});

describe('http.callerFacts, the missing person session', () => {
  /** What the handler does with it: refuse, and leave the ask to the chain. */
  const change = (from: 'window' | 'app'): CapabilityDefinition => ({
    ...probe(
      `probe.${from}`,
      { method: 'post', path: `/api/probe-${from}`, callerFacts: ['personSession'] },
      (_input, context) => {
        if (context.request?.callerFacts?.personSession?.missing(from)) {
          throw new CapabilityToolError({ code: 'PERSON_ONLY', error: 'Only a person.' });
        }
        return { ran: true };
      }
    ),
    // It changes nothing, so a key's level never decides what is compared.
    tier: 'observe',
  });
  const capabilities = [change('window'), change('app')];
  const serve = () => {
    const registry = composeRegistry([{ name: 'probe', capabilities }], { logger: noopLogger });
    const hand = new Hono<ApiEnv>();
    hand.post('/window', askForPersonBeforeChat(), (c) => c.json({ ran: true }));
    hand.post('/app', personOnlyModeChange(), (c) =>
      honoRequestFacts(c) ? c.json({ ran: true }) : problem(c, 'internal_error')
    );
    install.serve([
      { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
      { path: '/api/hand', routes: hand },
    ]);
  };
  const ROWS = CALLER_ROWS.filter(({ kind }) => kind === 'person, login off').flatMap((row) =>
    (['window', 'app'] as const).map((from) => ({ ...row, from }))
  );

  it.each(ROWS)('asks for it with $headers from the $from as the hand route did', async (row) => {
    serve();
    const send = async (url: string) => {
      const { status, body } = await install
        .as(row.kind, 'post', url)
        .set(row.headers)
        // The hand settings write asks only when the mode is in the body.
        .send(url.endsWith('/hand/app') ? { permissionMode: 'plan' } : {});
      return { status, code: body.code, detail: body.detail };
    };
    const hand = await send(`/api/hand/${row.from}`);
    // By hand, a caller with neither header fell through to the settings write's own refusal.
    const want = hand.status === 401 ? hand : { status: 200, code: undefined, detail: undefined };
    expect(await send(`/api/probe-${row.from}`)).toEqual(want);
    expect(await send(`/api/capabilities/probe.${row.from}/invoke`)).toEqual(want);
    const asked =
      'X-Client-Id' in row.headers || (row.from === 'app' && 'X-DorkOS-App' in row.headers);
    expect(want.status).toBe(asked ? 401 : 200);
  });

  it('never asks an agent, a key or a signed-in person for it', async () => {
    serve();
    for (const kind of ['verified agent', 'program key', 'person, login on'] as const) {
      const res = await install
        .as(kind, 'post', '/api/probe-app')
        .set('X-Client-Id', 'window-1')
        .send({});
      expect([res.status, res.body]).toEqual([200, { ran: true }]);
    }
  });
});
