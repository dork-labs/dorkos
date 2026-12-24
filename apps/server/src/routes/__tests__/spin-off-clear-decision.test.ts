/**
 * Only a person clears a spin-off's carried mark (Fewer asks item 12, Security's Must 2): the card
 * is answered through the approvals route's person bars and nowhere else. An agent's yes or no is
 * refused and the launch keeps waiting; a person's yes is what the launch spends. The real routes
 * behind the real `/api` chain, the real approval service and the launch's own hold.
 *
 * @vitest-environment node
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createApprovalsRoutes } from '../approvals.js';
import {
  askToStartClean,
  spendStartClean,
} from '../../services/conversations/chat-messages/spin-off/spin-off-clearing.js';
import {
  ANA,
  bindingFor,
  boundFrom,
  callerIn,
  fresh,
  markedLauncher,
  setUp,
  startServices,
  tearDown,
  type ClearWorld,
} from '../../services/conversations/chat-messages/spin-off/__tests__/spin-off-clearing.fixture.js';

const target = swappableServer();
let base: string;
let world: ClearWorld;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'spin-off-clear-route-')));
  initConfigManager(path.join(base, 'home'));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  world = setUp();
});
afterEach(tearDown);

/** The routes, answered by an agent whose identity the chain resolved, or by nobody named. */
function routesAs(caller: 'agent' | 'person') {
  return target.mount(
    honoGroupListener(
      {
        path: '/api/approvals',
        routes: createApprovalsRoutes(world.approvals, { isLoginEnabled: () => false }),
      },
      {
        before: async (c, next) => {
          if (caller === 'agent') c.set('agentIdentity', ANA);
          await next();
        },
      }
    )
  );
}

describe('the card that starts a spin-off unmarked', () => {
  it('refuses an agent’s answer and keeps waiting; a person’s yes is what clears it', async () => {
    const launcher = await markedLauncher();
    const binding = bindingFor(launcher);
    const child = fresh('child');
    const asking = askToStartClean(startServices, {
      caller: callerIn(launcher),
      marked: boundFrom(launcher),
      chat: child,
      binding,
    });
    await vi.waitFor(() => expect(world.approvals.listPending()).toHaveLength(1));
    const { approvalId } = world.approvals.listPending()[0]!;
    const decide = (caller: 'agent' | 'person', answer: string) =>
      request(routesAs(caller)).post(`/api/approvals/${approvalId}/decision`).send({ answer });

    for (const answer of ['once', 'deny']) {
      const refused = await decide('agent', answer);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('person_only');
    }
    // Still the person's to answer: the launch holds on, nothing decided.
    expect(world.approvals.listPending().map((card) => card.approvalId)).toEqual([approvalId]);

    expect((await decide('person', 'once')).status).toBe(200);
    const held = await asking;
    expect(held?.outcome).toBe('granted');
    expect(spendStartClean(startServices, held, binding, undefined, child)).toBe('cleared');
  });
});
