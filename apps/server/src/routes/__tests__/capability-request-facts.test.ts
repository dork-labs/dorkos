/**
 * What a capability handler learns about the HTTP request it was called on
 * (`context.request`, DOR-4978): the derived answers its owner and person
 * checks need, and never a header, so a cookie or a key cannot reach it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import request from '@dorkos/test-utils/supertest';
import { noopLogger } from '@dorkos/shared/logger';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
  type CapabilityHandlerContext,
} from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';

const fixtureTarget = swappableServer();

// The `/api` chain's host guard and session gate read the real config: login off.
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-capability-request-facts-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** The context the probe's handler last saw. */
let seen: CapabilityHandlerContext | undefined;

const probeDomain: CapabilityDomain = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.echo',
      title: 'Echo',
      description: 'Records its context.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      // A caller may send the facts' names; the handler never reads them from here.
      input: z.object({
        fromNetwork: z.boolean().optional(),
        networkTurnHeld: z.boolean().optional(),
      }),
      output: z.object({ ok: z.literal(true) }),
      surfaces: { http: { method: 'get', path: '/api/probe-echo' } },
      invoke: async (_deps, _input, context) => {
        seen = context;
        return { ok: true as const };
      },
    }),
  ],
};

// The gate verifies a presented key in every posture (DOR-5313): these are live keys.
useProgramKeys([
  { bearer: 'authorization-secret-value', keyId: 'key-facts', userId: 'user-program' },
]);

describe('context.request', () => {
  it('hands the handler derived answers, never a cookie or an Authorization value', async () => {
    const server = fixtureTarget.mount(honoGroupListener(capabilityGroup(probeDomain)));
    const res = await request(server)
      .get('/api/probe-echo')
      .set('Cookie', 'better-auth.session_token=cookie-secret-value')
      .set('Authorization', 'Bearer authorization-secret-value');
    expect(res.status).toBe(200);
    expect(seen?.request).toBeDefined();
    expect(Object.keys(seen!.request!).sort()).toEqual([
      'accountOwner',
      'agentShellDoor',
      'atThisComputerWithoutProgramKey',
      'clearsAgentBar',
      'fromNetwork',
      'frontDoorElsewhere',
      'frontDoorOwner',
      'heldNetworkOwner',
      'managesNotifications',
      'markedCrossSite',
      'networkTurnHeld',
      'notAnAgentCaller',
      'ownerOrNoAccount',
      'ownerProven',
      'personAtThisComputer',
      'personOnRestPath',
      'trustedOrigin',
    ]);
    const everything = JSON.stringify(seen);
    expect(everything).not.toContain('cookie-secret-value');
    expect(everything).not.toContain('authorization-secret-value');
  });
  it('never counts a program as the person on a read, with login off (DOR-5313, Security t2d)', async () => {
    // The answers every person-only read asks: the task list's operator fields
    // (`clearsAgentBar`), a heartbeat's and a promise's owner details (`accountOwner`).
    const read = async (headers: Record<string, string>) => {
      seen = undefined;
      const server = fixtureTarget.mount(honoGroupListener(capabilityGroup(probeDomain)));
      expect((await request(server).get('/api/probe-echo').set(headers)).status).toBe(200);
      return { agentBar: seen!.request!.clearsAgentBar, owner: seen!.request!.accountOwner };
    };
    expect(await read({ Authorization: 'Bearer authorization-secret-value' })).toEqual({
      agentBar: false,
      owner: false,
    });
    expect(await read({})).toEqual({ agentBar: true, owner: true });
  });

  it('counts only the person at this computer as personAtThisComputer, on both doors, with no owner yet (DOR-4978)', async () => {
    const registry = composeRegistry([probeDomain], { logger: noopLogger });
    const asks = async (headers: Record<string, string>, before?: MiddlewareHandler<ApiEnv>) => {
      const server = fixtureTarget.mount(
        honoGroupListener(
          [
            capabilityGroup(probeDomain),
            { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
          ],
          before ? { before } : {}
        )
      );
      const answers: boolean[] = [];
      for (const call of [
        () => request(server).get('/api/probe-echo'),
        () => request(server).post('/api/capabilities/probe.echo/invoke').send({}),
      ]) {
        seen = undefined;
        await call().set(headers).expect(200);
        answers.push(seen!.request!.personAtThisComputer);
      }
      return answers;
    };
    const fromNetwork: MiddlewareHandler<ApiEnv> = async (c, next) => {
      markIngress(c.env.incoming, 'lan');
      await next();
    };
    expect(await asks({})).toEqual([true, true]);
    expect(await asks({ 'X-DorkOS-Agent': 'made-up-token' })).toEqual([false, false]);
    expect(await asks({ Authorization: 'Bearer authorization-secret-value' })).toEqual([
      false,
      false,
    ]);
    expect(await asks({}, fromNetwork)).toEqual([false, false]);
  });

  it('takes the front-door and agent-bar answers from the server’s own gate, never a header (DOR-4978)', async () => {
    // Headers a caller could forge to claim the other place, or a session. (A forged
    // Origin or session cookie is refused before any capability runs, so neither is here.)
    const forged = {
      'X-Forwarded-For': '127.0.0.1',
      Forwarded: 'for=127.0.0.1;host=localhost',
      'X-Real-IP': '127.0.0.1',
      'X-Forwarded-Host': 'localhost',
      'X-DorkOS-Ingress': 'local',
    };
    const viaNetwork: MiddlewareHandler<ApiEnv> = async (c, next) => {
      markIngress(c.env.incoming, 'lan');
      // A network caller the gate asked a credential of: the owner's own sign-in.
      c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 's', route: 'lan' });
      await next();
    };
    const atThisComputer: MiddlewareHandler<ApiEnv> = async (c, next) => {
      c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 's', route: 'local' });
      await next();
    };
    const answers = async (
      before?: MiddlewareHandler<ApiEnv>,
      headers: Record<string, string> = {}
    ) => {
      seen = undefined;
      const server = fixtureTarget.mount(
        honoGroupListener(capabilityGroup(probeDomain), before ? { before } : {})
      );
      const res = await request(server).get('/api/probe-echo').set(headers);
      // A forged header may get the call refused outright; it may never flip an answer.
      if (res.status !== 200) return 'refused' as const;
      const facts = seen!.request!;
      return {
        owner: facts.frontDoorOwner,
        elsewhere: facts.frontDoorElsewhere,
        agentBar: facts.clearsAgentBar,
      };
    };
    // Off this computer: forged "local" headers flip neither answer.
    const network = await answers(viaNetwork);
    expect(network).toMatchObject({ owner: false, elsewhere: true });
    expect([network, 'refused']).toContainEqual(await answers(viaNetwork, forged));
    // At this computer: forged headers change nothing either.
    const local = await answers(atThisComputer);
    expect(local).not.toBe('refused');
    expect([local, 'refused']).toContainEqual(
      await answers(atThisComputer, { ...forged, 'X-Forwarded-For': '203.0.113.7' })
    );
  });

  it('works out markedCrossSite and trustedOrigin from the request, never the input (amendment 15)', async () => {
    const server = fixtureTarget.mount(honoGroupListener(capabilityGroup(probeDomain)));
    const facts = async (headers: Record<string, string>) => {
      seen = undefined;
      expect((await request(server).get('/api/probe-echo').set(headers)).status).toBe(200);
      const { markedCrossSite, trustedOrigin } = seen!.request!;
      return { markedCrossSite, trustedOrigin };
    };
    // A tool that is not a browser says neither word, and names no Origin.
    expect(await facts({})).toEqual({ markedCrossSite: false, trustedOrigin: true });
    expect(await facts({ 'Sec-Fetch-Site': 'cross-site' })).toEqual({
      markedCrossSite: true,
      trustedOrigin: true,
    });
    expect(await facts({ 'Sec-Fetch-Site': 'same-origin' })).toMatchObject({
      markedCrossSite: false,
    });
    expect(() => Object.assign(seen!.request!, { markedCrossSite: false })).toThrow(TypeError);
  });

  it('works out fromNetwork and networkTurnHeld from the gate on the REST path and /invoke, never from the input (DOR-4978)', async () => {
    const viaNetwork: MiddlewareHandler<ApiEnv> = async (c, next) => {
      markIngress(c.env.incoming, 'lan');
      c.set('user', { userId: 'teammate', credential: 'cookie', sessionId: 's', route: 'lan' });
      await next();
    };
    const registry = composeRegistry([probeDomain], { logger: noopLogger });
    const both = (before?: MiddlewareHandler<ApiEnv>) =>
      fixtureTarget.mount(
        honoGroupListener(
          [
            capabilityGroup(probeDomain),
            { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
          ],
          before ? { before } : {}
        )
      );
    const facts = () => {
      const { fromNetwork, networkTurnHeld } = seen!.request!;
      return { fromNetwork, networkTurnHeld };
    };
    const network = both(viaNetwork);
    await request(network).get('/api/probe-echo').expect(200);
    expect(facts()).toEqual({ fromNetwork: true, networkTurnHeld: true });
    await request(network)
      .post('/api/capabilities/probe.echo/invoke')
      .send({ fromNetwork: false, networkTurnHeld: false })
      .expect(200);
    expect(facts()).toEqual({ fromNetwork: true, networkTurnHeld: true });
    // Frozen: a handler cannot rewrite what the mount worked out.
    expect(() => Object.assign(seen!.request!, { fromNetwork: false })).toThrow(TypeError);
    const local = both();
    await request(local)
      .post('/api/capabilities/probe.echo/invoke')
      .send({ fromNetwork: true, networkTurnHeld: true })
      .expect(200);
    expect(facts()).toEqual({ fromNetwork: false, networkTurnHeld: false });
  });

  it('works out notAnAgentCaller from the caller principal: the person and a key yes, an agent no (amendment 14)', async () => {
    const asks = async (headers: Record<string, string>) => {
      seen = undefined;
      const server = fixtureTarget.mount(honoGroupListener(capabilityGroup(probeDomain)));
      await request(server).get('/api/probe-echo').set(headers).expect(200);
      return seen!.request!.notAnAgentCaller;
    };
    // The person at this computer, login off.
    expect(await asks({})).toBe(true);
    // A program: a live key passes, where clearsAgentBar refuses it.
    expect(await asks({ Authorization: 'Bearer authorization-secret-value' })).toBe(true);
    // An agent token, verified or not, reads as an agent, even beside a key.
    expect(await asks({ 'X-DorkOS-Agent': 'not-a-real-agent-token' })).toBe(false);
    expect(
      await asks({
        'X-DorkOS-Agent': 'not-a-real-agent-token',
        Authorization: 'Bearer authorization-secret-value',
      })
    ).toBe(false);
    expect(() => Object.assign(seen!.request!, { notAnAgentCaller: true })).toThrow(TypeError);
  });
});
