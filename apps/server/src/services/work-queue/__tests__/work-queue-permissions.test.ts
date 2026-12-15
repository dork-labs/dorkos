/** Security conditions on work-queue permission actions. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import {
  composeRegistry,
  type CapabilityInvocationContext,
} from '../../core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
  CapabilityGateRefusal,
} from '../../core/capabilities/tier-enforcement.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import { workQueueDomain } from '../work-queue-capabilities.js';
import { WorkQueueStore } from '../work-queue-store.js';
import { WorkQueueService } from '../work-queue-service.js';

const turn = vi.hoisted(() => ({ refusal: null as string | null, noted: [] as unknown[][] }));
vi.mock('../../connectors/access/turn-gate.js', () => ({
  anotherAgentTurnRefusal: () => turn.refusal,
  noteMarkedTurnRefusal: (...args: unknown[]) => turn.noted.push(args),
}));

const identity = { agentPath: '/agents/scout', displayName: 'Scout', createdAt: '2026-11-08' };
const context = { identity, sessionId: 'scout-chat' };
let approvals: ApprovalService;
let service: WorkQueueService;
let registry: ReturnType<typeof composeRegistry>;
let db: ReturnType<typeof createTestDb>;
let preset: 'full' | 'careful' = 'full';

beforeEach(() => {
  turn.refusal = null;
  turn.noted = [];
  preset = 'full';
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'queue-test', readOwnerAccount: () => null }),
  });
  service = new WorkQueueService({ store: new WorkQueueStore(db), holdOf: () => null, wake() {} });
  approvals = new ApprovalService(db);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  registry = composeRegistry([workQueueDomain], {
    logger: noopLogger,
    workQueueDeps: {
      service,
      agentIdForPath: () => 'scout',
      agentName: (id) =>
        ['scout', 'atlas'].includes(id) ? (id === 'scout' ? 'Scout' : 'Atlas') : undefined,
    },
  });
});
afterEach(() => {
  resetAuditTrail();
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
});

async function ask(id: string, input: unknown) {
  try {
    await registry.invoke(id, input, context);
    throw new Error('Action ran without asking');
  } catch (error) {
    if (!(error instanceof CapabilityGateRefusal) || error.decision.outcome !== 'approval_required')
      throw error;
    return error.decision.payload;
  }
}

it('refuses an unidentified or revoked caller with NO_AGENT before any approval card', async () => {
  const calls: Array<[string, unknown]> = [
    ['work-queue.list', {}],
    ['work-queue.configure', { before: { enabled: false, target: 1 }, changes: { enabled: true } }],
  ];
  const callers: CapabilityInvocationContext[] = [
    {},
    { identity: { ...identity, inactive: 'revoked' } },
  ];
  for (const caller of callers) {
    for (const [id, input] of calls) {
      await expect(registry.invoke(id, input, caller)).rejects.toMatchObject({
        payload: { code: 'NO_AGENT' },
      });
    }
  }
  expect(approvals.listPending()).toHaveLength(0);
});

it('asks for queue-on and a target increase even at Full, binding each field', async () => {
  service.update('scout', { enabled: false });
  for (const changes of [{ enabled: true }, { target: 2 }]) {
    const body = { before: { enabled: false, target: 1 }, changes };
    const card = await ask('work-queue.configure', body);
    expect(
      approvals.listPending().find((c) => c.approvalId === card.approvalId)?.alwaysOffered
    ).toBe(false);
  }
  expect(service.read('scout')).toMatchObject({ enabled: false, target: 1 });
});

it('narrows without Ask at Careful', async () => {
  preset = 'careful';
  service.update('scout', { enabled: true, target: 3 });
  await registry.invoke(
    'work-queue.configure',
    {
      before: { enabled: true, target: 3 },
      changes: { enabled: false, target: 1 },
    },
    context
  );
  expect(service.read('scout')).toMatchObject({ enabled: false, target: 1 });
  expect(approvals.listPending()).toHaveLength(0);
});

it('a yes cannot cross targets, fields or a changed before-value', async () => {
  for (const id of ['scout', 'atlas']) service.update(id, { enabled: false });
  const body = { before: { enabled: false, target: 1 }, changes: { enabled: true } };
  const card = await ask('work-queue.configure', body);
  approvals.grant(card.approvalId);
  await expect(
    registry.invoke(
      'work-queue.configure',
      { ...body, agentId: 'atlas' },
      { ...context, approvalToken: card.approvalToken }
    )
  ).rejects.toBeInstanceOf(CapabilityGateRefusal);
  service.update('scout', { target: 2 });
  await expect(
    registry.invoke('work-queue.configure', body, { ...context, approvalToken: card.approvalToken })
  ).rejects.toMatchObject({ payload: { code: 'STALE_QUEUE' } });
  expect(service.read('scout').enabled).toBe(false);
});

it.each(['GRANT_MARKED_TURN', 'GRANT_MARKS_UNREADABLE', 'GRANT_AGENT_STARTED'])(
  'refuses unsafe cross-agent setup before asking: %s',
  async (code) => {
    turn.refusal = code;
    service.update('atlas', { enabled: false });
    const body = {
      agentId: 'atlas',
      before: { enabled: false, target: 1 },
      changes: { enabled: true },
    };
    await expect(registry.invoke('work-queue.configure', body, context)).rejects.toMatchObject({
      payload: { code },
    });
    expect(approvals.listPending()).toHaveLength(0);
    expect(service.read('atlas').enabled).toBe(false);
    // DOR-4023: only a marked turn leaves the Full-autonomy Activity line.
    expect(turn.noted).toEqual(
      code === 'GRANT_MARKED_TURN'
        ? [
            [
              { sessionId: 'scout-chat', agentPath: '/agents/scout' },
              { id: 'work-queue.other_agent', title: "Change another agent's work queue" },
            ],
          ]
        : []
    );
  }
);

it.each(['GRANT_MARKED_TURN', 'GRANT_MARKS_UNREADABLE'])(
  'never lets a %s turn its own queue off: that holds every to-do, the owner’s too',
  async (code) => {
    turn.refusal = code;
    const body = { before: { enabled: true, target: 1 }, changes: { enabled: false } };
    await expect(registry.invoke('work-queue.configure', body, context)).rejects.toMatchObject({
      payload: { code },
    });
    expect(service.read('scout').enabled).toBe(true);
  }
);

it('records requester, exact target and before/after for a settings change', async () => {
  service.update('scout', { enabled: true, target: 2 });
  await registry.invoke(
    'work-queue.configure',
    { before: { enabled: true, target: 2 }, changes: { target: 1 } },
    context
  );
  const rows = db
    .select()
    .from(auditEvents)
    .all()
    .filter((r) => r.action === 'work-queue.configure' && r.actorKind === 'agent');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    actorKind: 'agent',
    actorName: 'Scout',
    targetId: 'scout',
    outcome: 'ok',
  });
  expect(JSON.parse(rows[0]!.change!)).toMatchObject([
    { field: 'workQueue', before: { target: 2 }, after: { target: 1 } },
  ]);
});
