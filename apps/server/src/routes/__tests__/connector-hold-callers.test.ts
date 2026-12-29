/**
 * Who may cancel a held connected-app action, and who it is said to be by, on its path and by id
 * (DOR-4978): real sign-ins and a real API key, through the real `/api` chain.
 *
 * @vitest-environment node
 */
import { noopLogger } from '@dorkos/shared/logger';
import { user as userTable } from '@dorkos/db';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnv } from '../../http/api-chain.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { connectorHoldDomain } from '../../services/connectors/execution/hold-capabilities.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityDeps,
} from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const cancel = vi.fn((_holdId: string, _by: unknown) => ({ ok: true }));
/** What waits under `hold-a`, until a test says it has gone. */
const WAITING = {
  requester: { agentPath: '/agents/scout', name: 'Scout', sessionId: 'chat-scout' },
  action: { actionName: 'Delete message', serviceName: 'Gmail' },
};
const cancellable = vi.fn((_holdId: string): typeof WAITING | undefined => WAITING);
const PATH = '/api/connectors/holds/hold-a';
const BY_ID = '/api/capabilities/connectors.cancel_held_action/invoke';

const owner = frontDoorStepUpHarness(() => {
  const registry = composeRegistry([connectorHoldDomain], {
    logger: noopLogger,
    connectorExecutionDeps: { holds: { cancel, cancellable } },
  } as unknown as CapabilityDeps);
  const ports = { prechecks: { 'connector-store': () => undefined } };
  const mounted = createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: connectorHoldDomain.capabilities,
    ports,
  });
  return [
    { path: '/', routes: new Hono<ApiEnv>().route('/', mounted) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
  ];
});

let key: string;
beforeAll(async () => {
  const userId = owner.db().select().from(userTable).all()[0]!.id;
  key = (await owner.auth()!.api.createApiKey({ body: { userId, name: 'Made-up program' } })).key;
});
let approvals: ApprovalService;
beforeEach(() => {
  vi.clearAllMocks();
  cancellable.mockReturnValue(WAITING);
  // Full autonomy, so only the rules under test decide.
  everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
});
afterEach(() => resetCapabilityTierGate());

/** Cancel with the API key alone, from this computer or from the network. */
const byKey = (ingress: 'direct' | 'lan', door: 'path' | 'id' = 'id') =>
  (door === 'path' ? owner.call('delete', PATH, ingress) : owner.call('post', BY_ID, ingress))
    .set('Cookie', '')
    .set('Authorization', `Bearer ${key}`)
    .send(door === 'path' ? undefined : { holdId: 'hold-a' });

describe('cancelling a held action', () => {
  it('is a person’s, signed in', async () => {
    const res = await owner.call('delete', PATH);
    expect([res.status, res.body]).toEqual([200, { status: 'cancelled', holdId: 'hold-a' }]);
    expect((await owner.call('post', BY_ID).send({ holdId: 'hold-a' })).status).toBe(200);
    expect(cancel.mock.calls.map(([, by]) => by)).toEqual([{ kind: 'person' }, { kind: 'person' }]);
  });

  describe.each(['path', 'id'] as const)('with a key, by its %s', (door) => {
    it('is refused at Read only, with no card', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS['Read only']);
      const res = await byKey('direct', door);
      expect([res.status, res.text]).toEqual([403, expect.stringContaining('Read only')]);
      expect(approvals.listPending()).toEqual([]);
      expect(cancel).not.toHaveBeenCalled();
    });

    it('waits for a person at Ask first', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS['Ask first']);
      const res = await byKey('direct', door);
      expect([res.status, res.text]).toEqual([202, expect.stringContaining('approval_required')]);
      // The card names the action, its app and the agent that asked, with the id to check it by.
      expect(approvals.listPending().map((card) => card.subject)).toEqual([
        { kind: 'held_action', label: '“Delete message” in Gmail, asked by Scout', id: 'hold-a' },
      ]);
      expect(cancel).not.toHaveBeenCalled();
    });

    it('is told the action has gone at Ask first, with no card', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS['Ask first']);
      cancellable.mockReturnValue(undefined);
      const res = await byKey('direct', door);
      expect(res.status).toBe(404);
      expect(res.text).toContain('is waiting under that id');
      expect(approvals.listPending()).toEqual([]);
      expect(cancel).not.toHaveBeenCalled();
    });

    it('is refused at Read only for an id nothing waits under, the same as for one that waits', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS['Read only']);
      const waiting = await byKey('direct', door);
      cancellable.mockReturnValue(undefined);
      const gone = await byKey('direct', door);
      expect([gone.status, gone.body]).toEqual([waiting.status, waiting.body]);
    });

    it('runs once the person approves, and is not said to be by a person', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS['Ask first']);
      const asked = await byKey('direct', door);
      approvals.grant(asked.body.approvalId);
      const res = await byKey('direct', door).set('X-DorkOS-Approval', asked.body.approvalToken);
      expect([res.status, res.body]).toEqual([200, { status: 'cancelled', holdId: 'hold-a' }]);
      expect(cancel.mock.calls.map(([, by]) => by)).toEqual([{ kind: 'unidentified' }]);
    });

    it('runs at Act, and is not said to be by a person', async () => {
      everyKeyReachesAll(PROGRAM_LEVELS.Act);
      expect((await byKey('direct', door)).status).toBe(200);
      expect(approvals.listPending()).toEqual([]);
      expect(cancel.mock.calls.map(([, by]) => by)).toEqual([{ kind: 'unidentified' }]);
    });
  });

  it.each(['path', 'id'] as const)(
    'is never said to be by a person when a key sends an approval header too, by its %s',
    async (door) => {
      everyKeyReachesAll(PROGRAM_LEVELS.Act);
      const res = await byKey('direct', door).set('X-DorkOS-Approval', 'made-up');
      expect(res.status).toBe(200);
      expect(cancel.mock.calls.map(([, by]) => by)).toEqual([{ kind: 'unidentified' }]);
    }
  );

  it('cancels by id for a key at Act that reaches only its own chats', async () => {
    installProgramReach({
      setting: () => ({ reach: 'own', level: PROGRAM_LEVELS.Act, wordsTrusted: false }),
      seated: () => new Set(),
      savedKeyId: () => undefined,
    });
    const res = await byKey('direct', 'id');
    expect([res.status, res.body]).toEqual([200, { status: 'cancelled', holdId: 'hold-a' }]);
    expect(cancel.mock.calls.map(([id, by]) => [id, by])).toEqual([
      ['hold-a', { kind: 'unidentified' }],
    ]);
  });

  it.each([
    ['path', {}],
    ['path', { 'X-DorkOS-Approval': 'made-up' }],
    ['id', {}],
    ['id', { 'X-DorkOS-Approval': 'made-up' }],
  ] as const)('refuses an API key from the network by its %s, with %o', async (door, headers) => {
    const res = await byKey('lan', door).set(headers);
    expect([res.status, res.body.code]).toEqual([403, 'not_from_network']);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('is a person’s from the network, by its path', async () => {
    expect((await owner.call('delete', PATH, 'lan')).status).toBe(200);
    expect(cancel.mock.calls.map(([, by]) => by)).toEqual([{ kind: 'person' }]);
  });
});
