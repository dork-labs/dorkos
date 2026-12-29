/**
 * The open mini app decisions, by path and by id (DOR-4978): the list waits for the mini apps
 * whichever door is used, says for this caller whether a yes needs "Confirm it's you", refuses a
 * repeated filter, and is no agent tool. A key that reaches only its own chats is refused both
 * doors in `routes/__tests__/program-reach-mini-apps.test.ts`.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { logger } from '../../../../lib/logger.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import { setTestOwner } from '../../../../routes/__tests__/test-owner.js';
import { extensionPersonDoorDeps } from '../../../../routes/extensions-approval.js';
import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/index.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import type { AgentIdentity } from '../../../core/agent-identity/agent-identity-service.js';
import { beginFirstStart, EXTENSIONS_READY_WAIT_MS } from '../../boot/extension-readiness.js';
import {
  createInboxFixture,
  shipDecision,
  type InboxFixture,
} from '../../inbox/__tests__/inbox-fixture.js';
import { setExtensionInbox } from '../../inbox/extension-inbox.js';
import { extensionDecisionListDomain } from '../extension-decision-list-capability.js';

const ID = 'extensions.list_inbox_decisions';
const target = swappableServer();
let home: string;
let fx: InboxFixture;
let via: 'lan' | 'own-tunnel' | undefined;
let agent: AgentIdentity | undefined;
let registry: CapabilityRegistry;

/** Serve the list on both doors, with no ready gate in front, waiting on `manager`'s start. */
function serve(manager?: object): void {
  registry = composeRegistry([extensionDecisionListDomain], {
    logger: noopLogger,
    extensionDecisionListDeps: manager ? { manager } : {},
  });
  target.mount(
    honoGroupListener(
      [
        {
          path: '/',
          routes: createCapabilityHttpRoutes({
            registry: () => registry,
            capabilities: extensionDecisionListDomain.capabilities,
          }),
        },
        { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
      ],
      {
        before: async (c, next) => {
          if (via) markIngress(c.env.incoming, via);
          if (agent) c.set('agentIdentity', agent);
          else c.set('user', { userId: 'owner', credential: 'cookie', sessionId: 'made-up' });
          await next();
        },
      }
    )
  );
}

/** Both doors, each asked with an optional filter. */
const DOORS = [
  [
    'by path',
    (extensionId?: string) =>
      request(target.server).get(
        `/api/extension-decisions${extensionId ? `?extensionId=${extensionId}` : ''}`
      ),
  ],
  [
    'by id',
    (extensionId?: string) =>
      request(target.server)
        .post(`/api/capabilities/${ID}/invoke`)
        .send(extensionId ? { extensionId } : {}),
  ],
] as const;

/** Leave one open question and one follow-up offer waiting. */
async function raiseBoth(): Promise<void> {
  let pending: string | null = null;
  fx.inbox.setHandler('flow', (event) => {
    pending = event.pendingActionId;
    return { keepOpen: true };
  });
  await fx.inbox.raise('flow', 'Flow', shipDecision());
  const [open] = fx.inbox.listOpen();
  await fx.inbox.answer(open.id, { action: 'approve' }, { kind: 'person' });
  await fx.inbox.resolve('flow', 'ship:DOR-2387', {
    outcome: 'approved',
    answering: pending!,
    offer: { text: 'Next time?', offerId: 'o' },
  });
  await fx.inbox.raise('flow', 'Flow', shipDecision({ key: 'second' }));
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ext-decision-list-')));
  initConfigManager(home);
  fx = createInboxFixture({ dorkHome: home });
  fx.inbox.markRunning('flow', 'Flow');
  via = undefined;
  agent = undefined;
  serve();
});
afterEach(() => {
  setTestOwner(null);
  fx.inbox.stop();
  fx.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('while the mini apps load', () => {
  it.each(DOORS)('waits %s and lists what is asked, never "none"', async (_door, list) => {
    fx.inbox.markStopped('flow');
    await fx.inbox.raise('flow', 'Flow', shipDecision());
    let loaded!: () => void;
    const manager = {};
    const start = beginFirstStart(manager, () => new Promise((resolve) => (loaded = resolve)));
    serve(manager);

    let answered = false;
    const answer = list().then((res) => {
      answered = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);

    fx.inbox.markRunning('flow', 'Flow');
    loaded();
    await start;
    const res = await answer;
    expect(res.status).toBe(200);
    expect(res.body.decisions).toHaveLength(1);
  });

  it.each(DOORS)('says so %s when they could not start', async (_door, list) => {
    const manager = {};
    await beginFirstStart(manager, async () => {
      throw new Error('disk gone');
    }).catch(() => undefined);
    serve(manager);
    const res = await list();
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'Mini apps couldn’t start. Restart DorkOS to try again.',
    });
  });

  it('says so when the wait runs out, with no gate in front', async () => {
    vi.useFakeTimers();
    const manager = {};
    void beginFirstStart(manager, () => new Promise(() => undefined));
    serve(manager);
    const refused = expect(registry.invoke(ID, {})).rejects.toMatchObject({
      payload: { code: 'EXTENSIONS_STARTING' },
    });
    await vi.advanceTimersByTimeAsync(EXTENSIONS_READY_WAIT_MS);
    await refused;
  });

  it('waits on the server’s own mini apps, and on none when it runs none', () => {
    const manager = {} as never;
    const activity = { emit: vi.fn() };
    expect(extensionPersonDoorDeps(manager, activity).extensionDecisionListDeps.manager).toBe(
      manager
    );
    expect(
      extensionPersonDoorDeps(undefined, activity).extensionDecisionListDeps
    ).not.toHaveProperty('manager');
  });

  it.each(DOORS)('says %s that the Inbox is not ready', async (_door, list) => {
    setExtensionInbox(null);
    const res = await list();
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'The inbox isn’t ready yet. Try again in a moment.',
    });
  });

  it.each(DOORS)('lists nothing %s on a server with no mini apps', async (_door, list) => {
    const res = await list();
    expect([res.status, res.body]).toEqual([200, { decisions: [], offers: [] }]);
  });
});

describe('whether a yes needs "Confirm it’s you"', () => {
  // At this computer a question never does, and a lasting offer does once an owner exists.
  const CALLERS = [
    ['at this computer, before an owner exists', undefined, null, false, false],
    ['at this computer, with an owner', undefined, 'owner', false, true],
    ['over remote access', 'own-tunnel', 'owner', true, true],
    ['over remote access, before an owner exists', 'own-tunnel', null, true, true],
    ['from the network', 'lan', 'owner', true, true],
  ] as const;

  it.each(CALLERS.flatMap((caller) => DOORS.map((door) => [...door, ...caller] as const)))(
    'is said %s %# for a caller',
    async (_door, list, _where, ingress, owner, decision, offer) => {
      await raiseBoth();
      via = ingress;
      setTestOwner(owner);
      const res = await list();
      expect(res.status).toBe(200);
      expect(res.body.decisions).toEqual([
        expect.objectContaining({ answerNeedsStepUp: decision }),
      ]);
      expect(res.body.offers).toEqual([expect.objectContaining({ answerNeedsStepUp: offer })]);
    }
  );

  it('is yes for a way in that cannot say where the caller is', async () => {
    await raiseBoth();
    expect(await registry.invoke(ID, {})).toMatchObject({
      decisions: [{ answerNeedsStepUp: true }],
      offers: [{ answerNeedsStepUp: true }],
    });
  });
});

it.each(DOORS.flatMap((door) => [[...door, undefined] as const, [...door, 'revoked'] as const]))(
  'answers an agent %s %# as before, switched off or not',
  async (_door, list, inactive) => {
    await fx.inbox.raise('flow', 'Flow', shipDecision());
    agent = {
      agentPath: '/made-up/agent',
      displayName: 'Made Up',
      createdAt: new Date().toISOString(),
      ...(inactive ? { inactive } : {}),
    };
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.decisions).toHaveLength(1);
  }
);

describe('the filter', () => {
  it.each(DOORS)('keeps one mini app’s questions %s', async (_door, list) => {
    fx.inbox.markRunning('other', 'Other');
    await fx.inbox.raise('flow', 'Flow', shipDecision());
    await fx.inbox.raise('other', 'Other', shipDecision({ link: undefined }));
    expect((await list()).body.decisions).toHaveLength(2);
    expect((await list('flow')).body.decisions).toEqual([
      expect.objectContaining({ extensionName: 'Flow' }),
    ]);
  });

  it.each([
    ['by path', () => DOORS[0][1]('a&extensionId=b')],
    [
      'by id',
      () =>
        request(target.server)
          .post(`/api/capabilities/${ID}/invoke`)
          .send({ extensionId: ['a', 'b'] }),
    ],
  ])('is refused twice %s, with the reasons', async (_door, twice) => {
    const res = await twice();
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      issues: { fieldErrors: { extensionId: expect.any(Array) } },
    });
  });
});

it('is no agent tool, on any MCP surface, and neither are the answers', () => {
  const surfaces = extensionDecisionListDomain.capabilities.map((c) => Object.keys(c.surfaces));
  expect(surfaces).toEqual([['http'], ['http'], ['http']]);
});

it.each(DOORS)(
  'answers a failure %s in the server’s own words, and logs none of it',
  async (_door, list) => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(fx.inbox, 'listOpen').mockImplementation(() => {
      throw new Error('made-up-raw-marker');
    });
    const res = await list();
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      code: 'internal_error',
      detail: 'DorkOS hit an error. It’s in the server log.',
    });
    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify([res.body, logged.mock.calls])).not.toContain('made-up-raw-marker');
  }
);
