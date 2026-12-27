/**
 * Registry invocations in the audit log (spec `audit-trail` PR2): an
 * unidentified change reaches the audit log without touching the Activity
 * feed, an identified one is recorded exactly once, and what a capability
 * records while it runs names the agent that called it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { activityEvents, auditEvents, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { ActivityService } from '../../../record/activity/activity-service.js';
import {
  CapabilityToolError,
  composeRegistry,
  defineCapability,
  type CapabilityRegistry,
} from '../../capabilities/index.js';
import { createCapabilityAttributionObserver } from '../capability-attribution.js';
import type { AgentIdentity } from '../agent-identity-service.js';
import { wireAuditTrail } from '../../../record/audit/wire-audit-trail.js';
import { recordAudit, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { runWithAuditActor } from '../../../record/audit/audit-context.js';
import { personBarPassed } from '../../capabilities/context/owner-authority.js';
import { PROGRAM_ACTOR_LABEL, personBarActivityActor } from '@dorkos/shared/activity-schemas';

const IDENTITY: AgentIdentity = {
  agentPath: '/projects/researcher',
  displayName: 'Researcher',
  createdAt: new Date().toISOString(),
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('capability calls in the audit log', () => {
  let db: Db;
  let registry: CapabilityRegistry;
  /** What `demo.fail` throws. */
  let thrown: unknown;

  beforeEach(() => {
    db = createTestDb();
    const activity = new ActivityService(db);
    wireAuditTrail({ db, activity, installId: 'inst-1', readOwnerAccount: () => null });
    registry = composeRegistry(
      [
        {
          name: 'demo',
          capabilities: [
            defineCapability({
              id: 'demo.change',
              title: 'Change a thing',
              description: 'Changes something reversible, and records a write of its own.',
              tier: 'act',
              area: null,
              input: z.object({}),
              output: z.object({ ok: z.boolean() }),
              surfaces: {},
              invoke: async () => {
                recordAudit({
                  action: 'demo.wrote',
                  operation: 'modify',
                  outcome: 'ok',
                  summary: 'Wrote',
                });
                return { ok: true };
              },
            }),
            defineCapability({
              id: 'demo.read',
              title: 'Read a thing',
              description: 'Reads.',
              tier: 'observe',
              area: null,
              input: z.object({}),
              output: z.object({ ok: z.boolean() }),
              surfaces: {},
              invoke: async () => ({ ok: true }),
            }),
            defineCapability({
              id: 'demo.fail',
              title: 'Fail at a thing',
              description: 'Throws what the test hands it.',
              tier: 'act',
              area: null,
              input: z.object({}),
              output: z.object({ ok: z.boolean() }),
              surfaces: {},
              invoke: async () => {
                throw thrown;
              },
            }),
            // Behind the person bar (DOR-4978): records its own Activity row from the pass.
            defineCapability({
              id: 'demo.barred',
              title: 'Change a person’s thing',
              description: 'Behind the person bar.',
              tier: 'act',
              area: null,
              areaNote: 'a test',
              input: z.object({}),
              output: z.object({ ok: z.boolean() }),
              surfaces: {
                http: {
                  method: 'post',
                  path: '/api/demo/barred',
                  audience: 'person',
                  callerBar: 'person',
                  personCopy: { code: 'person_only', subject: 'demo things', agent: 'No.' },
                },
              },
              invoke: async (_deps, _input, context) => {
                await activity.emit({
                  ...personBarActivityActor(context.personBar!.caller),
                  category: 'config',
                  eventType: 'config.demo_changed',
                  summary: 'Changed',
                });
                return { ok: true };
              },
            }),
          ],
        },
      ],
      { logger: noopLogger },
      createCapabilityAttributionObserver(activity)
    );
  });

  afterEach(() => resetAuditTrail());

  const audit = () =>
    db
      .select()
      .from(auditEvents)
      .all()
      .map((row) => [row.action, row.actorKind, row.actorId]);

  it('names an in-session call with no identity as unidentified, never the person whose turn it is', async () => {
    const owner = {
      actor: { accountId: 'install:inst-1', kind: 'person' as const, name: 'Owner' },
      surface: 'app' as const,
    };
    // The person's message started the turn, so their scope surrounds the call;
    // the session has no agent identity (not tied to one, or the mint failed).
    await runWithAuditActor(owner, () =>
      registry.invoke('demo.change', {}, { mcpServer: 'in-session', sessionId: 'session-9' })
    );
    await flush();

    expect(audit()).toEqual([
      ['demo.wrote', 'external', 'unidentified'],
      ['capability.invoked', 'external', 'unidentified'],
    ]);
  });

  it('records an unidentified change from the app or HTTP under the request actor, not in Activity', async () => {
    const owner = {
      actor: { accountId: 'install:inst-1', kind: 'person' as const, name: 'Owner' },
      surface: 'app' as const,
    };
    await runWithAuditActor(owner, () => registry.invoke('demo.change', {}));
    await flush();

    expect(db.select().from(activityEvents).all()).toHaveLength(0);
    expect(audit()).toEqual([
      ['demo.wrote', 'person', 'install:inst-1'],
      ['capability.invoked', 'person', 'install:inst-1'],
    ]);
  });

  it('records an identified change once, through Activity, and names the agent for its writes', async () => {
    const owner = {
      actor: { accountId: 'install:inst-1', kind: 'person' as const, name: 'Owner' },
      surface: 'app' as const,
    };
    // The person's scope surrounds the call (their message started the turn).
    await runWithAuditActor(owner, () =>
      registry.invoke('demo.change', {}, { identity: IDENTITY })
    );
    await flush();

    const rows = audit();
    expect(rows.filter(([action]) => action === 'capability.invoked')).toHaveLength(1);
    expect(rows.map(([action, kind]) => [action, kind])).toEqual([
      ['demo.wrote', 'agent'],
      ['capability.invoked', 'agent'],
    ]);
  });

  const said = 'notes/plan.md could not be saved';
  it.each([
    ['its own code', Object.assign(new Error(said), { code: 'FILE_TOO_LARGE' }), 'FILE_TOO_LARGE'],
    [
      'the code in a tool refusal',
      new CapabilityToolError({ error: said, code: 'conflict' }),
      'conflict',
    ],
    ['its class, with no code', new TypeError(said), 'TypeError'],
    ['its class, when the code is prose', Object.assign(new Error('x'), { code: said }), 'Error'],
    ['unknown, for what is no error', said, 'unknown'],
  ])('records a failed change by %s', async (_name, error, recorded) => {
    thrown = error;
    await expect(registry.invoke('demo.fail', {})).rejects.toBe(error);
    await flush();

    const [row] = db.select().from(auditEvents).all();
    expect(row).toMatchObject({ action: 'capability.failed', outcome: 'failed', error: recorded });
    expect(JSON.stringify(row)).not.toContain(said);
  });

  it('records an unidentified read as nothing', async () => {
    await registry.invoke('demo.read', {});
    await flush();
    expect(audit()).toEqual([]);
  });

  it('names a program the person bar let through as a program, and the person as today', async () => {
    const owner = {
      actor: { accountId: 'install:inst-1', kind: 'person' as const, name: 'Owner' },
      surface: 'app' as const,
    };
    // With login off a key-only caller passes the bar; it acted, not the owner. The
    // gate verified its key (DOR-5313), so the request's scope is that program.
    const program = {
      actor: {
        accountId: 'install:inst-1',
        kind: 'program' as const,
        name: 'Nightly report',
        programId: 'key-nightly',
      },
      surface: 'http' as const,
    };
    await runWithAuditActor(program, () =>
      registry.invoke('demo.barred', {}, { personBar: personBarPassed('program') })
    );
    await flush();
    const feed = () =>
      db
        .select()
        .from(activityEvents)
        .all()
        .map((row) => [row.actorType, row.actorLabel]);
    expect(feed()).toEqual([['system', PROGRAM_ACTOR_LABEL]]);
    const invoked = db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.action === 'capability.invoked');
    expect(invoked.map((row) => [row.actorKind, row.actorName, row.actorProgramId])).toEqual([
      ['program', 'Nightly report', 'key-nightly'],
    ]);

    // The person in the app is named as the hand route named them: You, the owner.
    await runWithAuditActor(owner, () =>
      registry.invoke('demo.barred', {}, { personBar: personBarPassed('person') })
    );
    await flush();
    expect(feed()[1]).toEqual(['user', 'You']);
    expect(audit().filter(([action]) => action === 'capability.invoked')[1]).toEqual([
      'capability.invoked',
      'person',
      'install:inst-1',
    ]);
  });
});
