/**
 * `personCallsUnrecorded`: a person's own call that ran leaves no audit row of the capability's.
 * Everyone else's does, and so does every refused or failed call, over both HTTP doors and the real
 * audit log.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { auditEvents } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import {
  CapabilityToolError,
  composeRegistry,
  type CapabilityInvocationContext,
} from '../../services/core/capabilities/index.js';
import type { CapabilityDefinition } from '../../services/core/capabilities/capability-definition.js';
import { buildCaller } from '../../services/core/capabilities/context/caller.js';
import { mintRoomAuthorPass } from '../../services/core/capabilities/context/room-author.js';
import {
  leavesNoAuditRow,
  UNRECORDED_CAPABILITY_IDS,
} from '../../services/core/capabilities/context/unrecorded-call.js';
import { KEY_WRITES } from '../../lib/program-reach/key-writes.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { wireAuditTrail } from '../../services/record/audit/wire-audit-trail.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { probe } from './mount-piece-harness.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

/** The closed list, with the made-up id added as a reviewed edit would, and taken off after. */
const listed = UNRECORDED_CAPABILITY_IDS as Set<string>;
/** The key table, with an answer for the made-up id, so a key's call reaches the audit rule. */
const keyWrites = KEY_WRITES as Record<string, (typeof KEY_WRITES)[string]>;
beforeAll(() => {
  listed.add('probe.signal');
  keyWrites['probe.signal'] = 'own';
});
afterAll(() => {
  listed.delete('probe.signal');
  delete keyWrites['probe.signal'];
});

const Input = z.object({ id: z.string(), refuse: z.boolean().optional() });
const run = (input: unknown) => {
  if ((input as z.infer<typeof Input>).refuse) {
    throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'none' });
  }
  return { ok: true };
};
// The request fallback leaves this path out, as it leaves out the hand route it stands for.
const path = '/api/probe-chats/{id}/devtools/ingest';
const signal: CapabilityDefinition = {
  ...probe('probe.signal', { method: 'post', path }, run, Input),
  personCallsUnrecorded: true,
};
const plain = probe('probe.plain', { method: 'post', path: '/api/probe-plain/{id}' }, run, Input);
/** One feed, which the audit log copies an agent's calls from. */
let feed: ActivityService | undefined;
const activity = () => (feed ??= new ActivityService(install.stores().db));
const compose = (capabilities: CapabilityDefinition[]) =>
  composeRegistry(
    [{ name: 'probe', capabilities }],
    { logger: noopLogger },
    createCapabilityAttributionObserver(activity())
  );

let registry: ReturnType<typeof compose>;
const install = roomAuthorInstall(() => {
  const capabilities = [signal, plain];
  registry = compose(capabilities);
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

let before = 0;
const rows = () => install.stores().db.select().from(auditEvents).all();
beforeAll(() => {
  const { db } = install.stores();
  wireAuditTrail({ db, activity: activity(), installId: 'inst-1', readOwnerAccount: () => null });
});
beforeEach(() => (before = rows().length));
afterAll(() => resetAuditTrail());

/** What was recorded since the test began, once a later recorded call has landed too. */
async function recorded(): Promise<string[]> {
  await registry.invoke('probe.plain', { id: 'sentinel' });
  const since = () => rows().slice(before);
  await vi.waitFor(() => expect(since().some((row) => row.targetId === 'probe.plain')).toBe(true));
  return since()
    .filter((row) => row.targetId !== 'probe.plain')
    .map((row) => `${row.action} ${row.targetId}`);
}
const byPath = (kind: CallerKind, body: object = {}) =>
  install.as(kind, 'post', '/api/probe-chats/a/devtools/ingest').send(body);
const byId = (kind: CallerKind, body: object = {}) =>
  install.as(kind, 'post', '/api/capabilities/probe.signal/invoke').send({ id: 'a', ...body });

const RAN = 'capability.invoked probe.signal';
const FAILED = 'capability.failed probe.signal';

describe('personCallsUnrecorded', () => {
  it('leaves no row of its own for the person', async () => {
    expect((await byPath('person, login on')).status).toBe(200);
    expect(await recorded()).toEqual([]);
  });

  it('by id, leaves the request’s own row and nothing more', async () => {
    expect((await byId('person, login on')).status).toBe(200);
    await vi.waitFor(async () =>
      expect(await recorded()).toEqual(['http.post /api/capabilities/probe.signal/invoke'])
    );
  });

  it.each<CallerKind>(['verified agent', 'unverified token', 'program key', 'person, login off'])(
    'records a call from %s, whom no session names a person, on its path',
    async (kind) => {
      expect((await byPath(kind)).status).toBe(200);
      expect(await recorded()).toEqual([RAN]);
    }
  );

  it('records an agent’s call by id', async () => {
    expect((await byId('verified agent')).status).toBe(200);
    expect(await recorded()).toContain(RAN);
  });

  it('records the person’s call when it was refused', async () => {
    expect((await byPath('person, login on', { refuse: true })).status).toBe(404);
    expect(await recorded()).toEqual([FAILED]);
  });

  describe('in process', () => {
    const callerPass = buildCaller({ headers: {} } as never, {
      isPerson: () => true,
      ownerAccountId: () => 'owner',
      agentIdAt: () => undefined,
    })!;
    const agent = { agentPath: '/agents/ana', displayName: 'Ana', createdAt: '2026-01-01' };
    const invoke = (context: CapabilityInvocationContext) =>
      registry.invoke('probe.signal', { id: 'a' }, { userId: install.ownerId(), ...context });

    it('leaves no row for a named person', async () => {
      await invoke({ callerPass });
      expect(await recorded()).toEqual([]);
    });

    it.each<[string, CapabilityInvocationContext]>([
      ['nobody named', {}],
      ['a look-alike person', { callerPass: { identity: { kind: 'person' } } as never }],
      ['an agent beside the person', { callerPass, identity: agent }],
      ['an unverified agent token', { callerPass, agentIdentityPresented: true }],
      ['a call from an MCP server', { callerPass, mcpServer: 'external' }],
      [
        'a key beside the person',
        {
          callerPass,
          keyWrites: {
            refusal: () => undefined,
            asks: () => false,
            mayAsk: () => false,
            runsUnasked: () => false,
            filesHold: () => undefined,
          },
        },
      ],
    ])('records %s', async (_who, context) => {
      await invoke(context);
      expect(await recorded()).toEqual([RAN]);
    });

    it('records a call whose room author refused, though the handler carried on', async () => {
      const quiet: CapabilityDefinition = {
        ...signal,
        invoke: async (_deps, _input, context) => {
          try {
            context.roomAuthor!();
          } catch {
            return { ok: true };
          }
          return { ok: false };
        },
      };
      const roomAuthorPass = mintRoomAuthorPass(() => {
        throw new Error('made up');
      });
      const swallowing = compose([quiet]);
      const userId = install.ownerId();
      await swallowing.invoke('probe.signal', { id: 'a' }, { userId, callerPass, roomAuthorPass });
      expect(await recorded()).toEqual([RAN]);
    });
  });

  it.each<[string, object, boolean]>([
    ['the person alone', {}, true],
    ['a settings allow', { approval: { via: 'permission' } }, true],
    ['a call somebody said yes to', { approval: { via: 'approval' } }, false],
    ['a token that did not verify', { agentIdentityPresented: true }, false],
    ['a caller the space made no member', { member: 'outside' }, false],
  ])('decides for %s', (_who, extra, want) => {
    const context = { caller: { kind: 'person', accountId: 'owner' }, ...extra } as never;
    expect(leavesNoAuditRow(signal, context, {}, true)).toBe(want);
    expect(leavesNoAuditRow(plain, context, {}, true)).toBe(false);
  });

  it.each<[string, Partial<CapabilityDefinition>, RegExp]>([
    ['off the closed list', { id: 'probe.other' }, /may not leave/],
    ['that only reads', { tier: 'observe' }, /an act that holds none/],
    ['that cannot be undone', { tier: 'destructive' }, /an act that holds none/],
    ['that kept its audit name', { auditAction: 'mcp.probe' }, /are recorded/],
  ])('refuses to compose one %s', (_what, extra, message) => {
    expect(() => compose([{ ...signal, ...extra }])).toThrow(message);
  });

  it('is declared by every id on the closed list, and by no other', () => {
    const declared = composeCapabilityRegistryForDocs()
      .capabilities.filter((capability) => capability.personCallsUnrecorded)
      .map(({ id }) => id);
    expect(declared).toEqual([...listed].filter((id) => id !== 'probe.signal'));
  });
});
