import { activityEvents } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { sessionPath } from '@dorkos/shared/session-link';
import { isBlockingInteractionEventType } from '@dorkos/shared/session-stream';
import type { StreamEvent } from '@dorkos/shared/types';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { ActivityService } from '../../record/activity/activity-service.js';
import { createCapabilityAuthorityBinding } from '../../connectors/principal/capability-authority-binding.js';
import { getAgentIdentityService } from '../../core/agent-identity/index.js';
import { ApprovalService } from '../../core/approvals/index.js';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../core/capabilities/index.js';
import {
  choseFullAutonomy,
  resetChosenTurns,
  setMarkedFullActivity,
} from '../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { marksOf } from '../../core/turn-power/turn-levels.js';
import { toolTurnFixture as codexFixture } from '../codex/__tests__/tool-turn/fixture.js';
import {
  assistantMessage,
  messageUpdated,
  partUpdated,
  textPart,
} from '../opencode/__tests__/opencode-sse-fixtures.js';
import { toolTurnFixture as openCodeFixture } from '../opencode/__tests__/tool-turn/fixture.js';

// On Linux the first Codex Full start in a process waits for its home's file scan.
vi.setConfig({ testTimeout: 30_000 });

type Fixture = Awaited<ReturnType<typeof codexFixture | typeof openCodeFixture>>;
const ADAPTERS = [
  ['Codex', codexFixture],
  ['OpenCode', openCodeFixture],
] as const;
const CHAT = 's1';
const ACTION = 'connectors.execute_write';

afterEach(() => {
  setMarkedFullActivity(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  resetChosenTurns();
  resetLiveOutsiderTurns();
});

/** Keep the scripted edge open while the registered adapter's actual binding can be observed. */
function start(fixture: Fixture, permissionCeiling?: MessageOpts['permissionCeiling']) {
  const readyIndex = fixture.opens.mock.calls.length;
  let release!: (reply: string | undefined) => void;
  const released = new Promise<string | undefined>((resolve) => {
    release = resolve;
  });
  if ('server' in fixture) {
    fixture.server.nextTurn(async (turn) => {
      const reply = await released;
      if (reply) turn.agentMessage(reply);
      turn.complete();
    });
  }
  const events: StreamEvent[] = [];
  const stream = fixture.sessions.get(fixture.runtime.type).sendMessage(CHAT, 'Draft fixture', {
    cwd: fixture.desk,
    forAgent: fixture.home,
    ...(permissionCeiling ? { permissionCeiling } : {}),
  });
  const finished = (async () => {
    for await (const event of stream) events.push(event);
  })();
  return {
    events,
    async current() {
      return Promise.race([
        vi.waitFor(async () => {
          const opened = await fixture.opens.mock.results[readyIndex]?.value;
          const input = fixture.opens.mock.calls[readyIndex]?.[0];
          if (!opened || !input?.canonicalCwd)
            throw new Error('Runtime has not opened its directory-bound tool turn');
          const resolved = await fixture.service.resolve({
            bearer: opened.bearer,
            expectedRuntime: fixture.runtime.type,
            expectedCanonicalCwd: input.canonicalCwd,
          });
          if (resolved.status !== 'resolved') throw new Error('Expected a live runtime principal');
          const caller = await fixture.service.resolveToolTurn(resolved.principal);
          return { caller, principal: resolved.principal, facts: caller.read() };
        }),
        finished.then(() => {
          throw new Error('Turn ended before its tool binding could be observed');
        }),
      ]);
    },
    async finish(reply?: string) {
      release(reply);
      if ('sidecar' in fixture && fixture.sidecar.client.session.create.mock.calls.length > 0) {
        if (reply) {
          const id = await fixture.nativeId();
          fixture.sidecar.emit(messageUpdated(assistantMessage(id)));
          fixture.sidecar.emit(partUpdated(textPart(id, 'part_text', reply)));
        }
        await fixture.finish();
      }
      await finished;
    },
  };
}

it.each(ADAPTERS)(
  '%s keeps saved Full on an ordinary text turn without a mode override',
  async (_, make) => {
    const fixture = await make();
    onTestFinished(() => fixture.close());
    fixture.runtime.ensureSession(CHAT, { cwd: fixture.desk, permissionMode: 'default' });
    await fixture.runtime.updateSession(CHAT, { permissionMode: 'bypassPermissions' });
    const turn = start(fixture);
    try {
      const live = await turn.current();
      expect(marksOf(CHAT, fixture.home)).toEqual({});
      expect(live.facts).toMatchObject({
        effectiveMode: 'bypassPermissions',
        chosenMode: 'bypassPermissions',
      });
    } finally {
      await turn.finish('Ready.');
    }
    expect(turn.events).toContainEqual({ type: 'text_delta', data: { text: 'Ready.' } });
    if ('server' in fixture)
      expect(turn.events).toContainEqual({
        type: 'session_status',
        data: expect.objectContaining({ terminalReason: 'completed' }),
      });
    expect(turn.events.filter(({ type }) => type === 'done')).toEqual([
      { type: 'done', data: { sessionId: CHAT } },
    ]);
    expect(
      turn.events.filter(
        ({ type }) =>
          isBlockingInteractionEventType(type) ||
          type === 'capability_approval_required' ||
          type === 'error'
      )
    ).toEqual([]);
    expect(new ApprovalService(fixture.db).listPending()).toEqual([]);
    expect(fixture.sessions.storedPermissionModeOf(CHAT)).toBe('bypassPermissions');
  }
);

it.each(ADAPTERS)(
  '%s records an unasked marked Full action and keeps an owner-bound ask',
  async (_, make) => {
    const fixture = await make();
    onTestFinished(() => fixture.close());
    const identities = getAgentIdentityService();
    const agent = fixture.mesh.getByPath(fixture.home);
    if (!identities || !agent) throw new Error('Expected the registered fixture agent');
    await identities.mint({ agentPath: fixture.home, displayName: 'Draft fixture agent' });
    fixture.runtime.ensureSession(CHAT, {
      cwd: fixture.desk,
      permissionMode: 'bypassPermissions',
    });
    await fixture.runtime.updateSession(CHAT, { permissionMode: 'bypassPermissions' });

    const effects: string[] = [];
    const registry = composeRegistry(
      [
        {
          name: 'connectors',
          capabilities: [
            defineCapability({
              id: ACTION,
              title: 'Create a fixture draft',
              description: 'Record one in-memory draft.',
              tier: 'act',
              area: null,
              input: z.object({ operation: z.literal('draft') }),
              output: z.object({ ok: z.literal(true) }),
              surfaces: {},
              preflight: async () => ({
                authorityBinding: createCapabilityAuthorityBinding({
                  digest: 'draft-fixture',
                  ownerKind: 'local_install',
                  ownerId: 'test',
                  agentId: agent.id,
                  connectionId: 'draft-fixture-connection',
                  operationRevisionId: 'draft',
                }),
                outward: false,
              }),
              invoke: async (_deps, input) => {
                effects.push(input.operation);
                return { ok: true as const };
              },
            }),
          ],
        },
      ],
      { logger: noopLogger }
    );
    const approvals = new ApprovalService(fixture.db);
    initCapabilityTierGate({ approvals });
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    });
    setMarkedFullActivity(new ActivityService(fixture.db));

    const full = start(fixture, CARRIED_OUTSIDER_LEVEL);
    const invoke = async ({ caller, principal }: Awaited<ReturnType<typeof full.current>>) => {
      await caller.assertCurrent();
      const identity = await identities.describeAgent(caller.agentHome);
      if (!identity || identity.inactive) throw new Error('Expected the fixture agent identity');
      return registry.invoke(
        ACTION,
        { operation: 'draft' },
        {
          identity,
          agentIdentityPresented: true,
          sessionId: caller.sessionId,
          serverPrincipal: principal,
        }
      );
    };
    try {
      const live = await full.current();
      expect(live.facts).toMatchObject({
        effectiveMode: 'bypassPermissions',
        chosenMode: 'bypassPermissions',
      });
      expect(choseFullAutonomy(live.caller.sessionId)).toBe(true);
      await expect(invoke(live)).resolves.toEqual({ ok: true });
    } finally {
      await full.finish();
    }
    expect(full.events.filter((event) => event.type.endsWith('approval_required'))).toEqual([]);
    expect(approvals.listPending()).toEqual([]);
    expect(effects).toEqual(['draft']);
    const notices = () =>
      fixture.db
        .select()
        .from(activityEvents)
        .all()
        .filter((event) => event.eventType === 'agent.marked_full_action');
    const fullNotices = notices();
    expect(fullNotices).toMatchObject([
      { actorId: fixture.home, resourceId: ACTION, linkPath: sessionPath({ session: CHAT }) },
    ]);
    expect(JSON.parse(fullNotices[0]!.metadata!)).toEqual({
      actionId: ACTION,
      agentPath: fixture.home,
      sessionId: CHAT,
    });

    const held = start(fixture, [CARRIED_OUTSIDER_LEVEL, { asks: 'always', reach: 'read' }]);
    try {
      const live = await held.current();
      expect(live.facts).toMatchObject({ effectiveMode: 'default', chosenMode: 'default' });
      expect(choseFullAutonomy(live.caller.sessionId)).toBe(false);
      await expect(invoke(live)).rejects.toMatchObject({
        decision: { outcome: 'approval_required' },
      });
    } finally {
      await held.finish();
    }
    expect(approvals.listPending()).toHaveLength(1);
    expect(effects).toEqual(['draft']);
    expect(fixture.sessions.storedPermissionModeOf(CHAT)).toBe('bypassPermissions');
    expect(notices()).toEqual(fullNotices);
  }
);
