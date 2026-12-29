/**
 * An action's own input rule runs for a computer someone else linked (spec
 * `space-computer-contract` §5.3, the wire table's row 8c). Every action that registers
 * one has a case here: from such a computer an unmarked call that reaches outside the team waits
 * for a person; from a computer the owner linked, and on the home, the same call is decided as
 * local; and a call that stays inside the team is decided as local everywhere. Driven through the
 * real registry, permission gate, tier gate and rules; only the turn runner stands in.
 *
 * @vitest-environment node
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { mockInterruptReceipt } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { registerNotifyUserHold } from '../../../../../startup/steps/capability-wiring/notify-user-hold.js';
import { registerRoomWriteHolds } from '../../../../../startup/steps/capability-wiring/room-write-holds.js';
import { docChannelDomain } from '../../../../canvas/doc-channel/grant-capabilities.js';
import { relayMessageAgentToolsDomain } from '../../../../relay/agent-tools/relay-message-capabilities.js';
import { ROOM_DOMAINS } from '../../../../rooms/doors/index.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  type RoomHarness,
  type ScriptedTurnRunner,
} from '../../../../rooms/__tests__/room-test-harness.js';
import { resetFreshnessForTests } from '../../../../rooms/messages/room-freshness.js';
import { writesComputerRecord } from '../../../../space-computers/record-writes.js';
import type { AgentIdentity } from '../../../agent-identity/index.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { uiDomain } from '../../../self-description/dorkos-registry.js';
import { noteChosenTurn, resetChosenTurns } from '../../../turn-power/full-autonomy.js';
import {
  CapabilityGateRefusal,
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityDomain,
  type CapabilityRegistry,
} from '../../index.js';
import { gateViewOf } from '../../declarations/gate-action.js';
import { initPermissionGate, resetPermissionGate } from '../../permission-enforcement.js';
import { hasMarkedHoldByInput, registerMarkedHoldByInput } from '../../pre-gate-refusals.js';
import { mintWireComputerProof } from '../wire-proof.js';
import { handComputerRecordRule, wireCallOf, wireRuleOf } from '../wire-table.js';

// As startup does: the computer record's own rule for the table's first row.
handComputerRecordRule(writesComputerRecord);

/** `apps/server/src`, from this file's folder. */
const SRC = path.resolve(import.meta.dirname, '../../../../..');
const SEAT = 'bo-seat';
const BO: AgentIdentity = {
  agentPath: '/agents/bo',
  displayName: 'Bo',
  createdAt: new Date().toISOString(),
};
const EVENT_ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

/** Where one test's calls land. */
interface World {
  room: RoomWithRoster;
  guestId: string;
  boId: string;
}

/** One action with an input rule: the capability it is, and a call of it. */
interface Case {
  /** The capability's registry id; its gate id is the case's key. */
  capability: string;
  /** A call that reaches outside the team, in a room with a guest. */
  outside: (world: World) => Record<string, unknown>;
  /** The same call kept inside the team, where it is not the outside call in a team-only room. */
  inside?: (world: World) => Record<string, unknown>;
}

/** Every action that registers an input rule, by the id the gate files it under. */
const CASES: Record<string, Case> = {
  relay_notify_user: {
    capability: 'relay.notify_user',
    outside: () => ({ message: 'The numbers are ready.' }),
    inside: () => ({ message: 'The numbers are ready.', channel: 'own' }),
  },
  'rooms.post': {
    capability: 'rooms.post',
    outside: ({ room }) => ({ roomId: room.id, text: 'The plan is ready.', confirm: true }),
  },
  'rooms.post_message': {
    capability: 'rooms.post_message',
    outside: ({ room }) => ({ roomId: room.id, text: 'The plan is ready.' }),
  },
  'rooms.reply_in_thread': {
    capability: 'rooms.reply_in_thread',
    outside: ({ room }) => ({ roomId: room.id, rootEntryId: 'entry-1', text: 'Agreed.' }),
  },
  'rooms.merge': {
    capability: 'rooms.merge',
    outside: ({ room }) => ({ roomId: room.id, summary: 'Add the launch plan' }),
  },
  'rooms.update': {
    capability: 'rooms.update',
    outside: ({ room }) => ({ roomId: room.id, topic: 'Launch week' }),
  },
  'rooms.create': {
    capability: 'rooms.create',
    outside: ({ guestId }) => ({ kind: 'channel', title: 'launch-2', members: [guestId] }),
    inside: ({ boId }) => ({ kind: 'channel', title: 'launch-2', members: [boId] }),
  },
  'rooms.add_members': {
    capability: 'rooms.add_members',
    outside: ({ room, guestId }) => ({ roomId: room.id, members: [guestId] }),
    inside: ({ room, boId }) => ({ roomId: room.id, members: [boId] }),
  },
  'rooms.open_canvas_document': {
    capability: 'rooms.open_canvas_document',
    outside: ({ room }) => ({
      roomId: room.id,
      content: { type: 'markdown', content: 'The plan' },
    }),
  },
  'rooms.change_canvas_document': {
    capability: 'rooms.change_canvas_document',
    outside: ({ room }) => ({
      roomId: room.id,
      documentId: 'doc-room',
      content: { type: 'markdown', content: 'The new plan' },
    }),
  },
  'ui.control': {
    capability: 'ui.control',
    outside: ({ room }) => ({
      action: 'open_canvas',
      content: { type: 'markdown', content: 'The plan' },
      target: { roomId: room.id },
    }),
  },
  'ui.send_canvas_event': {
    capability: 'ui.send_canvas_event',
    outside: () => ({
      documentId: 'doc-room',
      eventId: EVENT_ID,
      type: 'plan.updated',
      payload: {},
    }),
  },
  'ui.patch_canvas_state': {
    capability: 'ui.patch_canvas_state',
    outside: () => ({
      documentId: 'doc-room',
      eventId: EVENT_ID,
      expectedStateRev: 0,
      operations: [{ op: 'set', path: '/plan', value: 'ship' }],
    }),
  },
};

/** Actions with an input rule that no other computer may ask for at all, whoever linked it. */
const HOME_ONLY: Record<string, (world: World) => Record<string, unknown>> = {
  'rooms.open': ({ boId }) => ({
    kind: 'channel',
    title: 'launch-2',
    members: [boId],
    agentPaths: [],
  }),
};

/** Bo's two chats: a Telegram group, and the owner's own one-to-one chat on another connection. */
function relayDeps(): AgentToolDeps {
  const chats = [
    {
      id: '00000000-0000-4000-8000-00000000000b',
      on: 'tg-1',
      kind: 'group',
      chatId: '-900',
      at: 2,
    },
    {
      id: '00000000-0000-4000-8000-00000000000a',
      on: 'own',
      kind: 'private',
      chatId: '555',
      at: 1,
    },
  ];
  return {
    meshCore: { getSubjectByPath: () => ({ subject: 'relay.agent.bo', agentId: 'agent-bo' }) },
    bindingStore: {
      getAll: () =>
        chats.map(({ id, on, kind, chatId }) => ({
          id,
          adapterId: on,
          agentId: 'agent-bo',
          platformChatType: kind,
          chatId,
          canInitiate: true,
          enabled: true,
        })),
    },
    bindingRouter: {
      getSessionsByBinding: (id: string) =>
        chats
          .filter((chat) => chat.id === id)
          .map(({ chatId, at }) => ({
            scope: 'chat',
            chatId,
            sessionId: `s-${chatId}`,
            lastActivityAt: at,
          })),
    },
    adapterManager: {
      listAdapters: () =>
        ['tg-1', 'own'].map((id) => ({
          config: { id, type: 'telegram', config: { approverAllowlist: '555' } },
        })),
    },
  } as unknown as AgentToolDeps;
}

/** What a call answers once the gate has let it reach its handler. */
class ReachedHandler extends Error {}

/** A domain whose handlers only say they were reached; its gate facts and rules are its own. */
function stoppedAtHandler(domain: CapabilityDomain): CapabilityDomain {
  const invoke = async () => {
    throw new ReachedHandler();
  };
  return {
    ...domain,
    capabilities: domain.capabilities.map((capability) => ({ ...capability, invoke })),
  };
}

/** Every source file under a folder, tests left out. */
function sourcesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourcesUnder(at);
    return entry.name.endsWith('.ts') ? [at] : [];
  });
}

describe('an action’s own input rule over the wire', () => {
  let home: string;
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let approvals: ApprovalService;
  let world: World;

  /** Bring a guest into the room, so its words reach someone outside the team. */
  const addGuest = () =>
    harness.store.addMember({
      roomId: world.room.id,
      authorId: world.guestId,
      responseMode: 'mention-only',
      joinedAt: new Date().toISOString(),
    });

  /**
   * Make one call from a clean turn, and answer the gate's refusal, or `'as local'` when the call
   * reached its handler. Anything else it throws fails the test.
   */
  async function gateAnswer(
    capability: string,
    input: Record<string, unknown>,
    from: 'home' | 'owner-linked' | 'someone-elses'
  ) {
    const wireComputer = mintWireComputerProof({
      hostId: 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01',
      bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
      ownerLinked: from === 'owner-linked',
    });
    const thrown: unknown = await registry
      .invoke(capability, input, {
        identity: BO,
        sessionId: SEAT,
        mcpServer: 'in-session',
        retryChannel: 'mcp-argument',
        ...(from === 'home' ? {} : { wireComputer }),
      })
      .then(() => undefined)
      .catch((error: unknown) => error);
    if (thrown instanceof ReachedHandler) return 'as local';
    if (thrown instanceof CapabilityGateRefusal) return thrown.decision.payload;
    throw thrown;
  }

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'wire-input-rules-'));
    vi.stubEnv('DORK_HOME', home);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    approvals = new ApprovalService(createTestDb());
    initCapabilityTierGate({ approvals });
    resetFreshnessForTests();
    resetChosenTurns();
    const runner: ScriptedTurnRunner = {
      turns: [],
      interrupted: [],
      ...roomVoice(),
      interrupt: () => Promise.resolve(mockInterruptReceipt('not-running')),
      async run(request) {
        const sessionId = request.sessionId ?? SEAT;
        request.onSessionBound(sessionId);
        return { sessionId, text: null };
      },
    };
    harness = createRoomHarness({
      agents: agentLookupFor({
        '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
      }),
      runner,
      operatorName: () => 'Casey',
      isOwnerMadeAgent: () => true,
    });
    const operatorDeps = relayDeps();
    registry = composeRegistry(
      [...ROOM_DOMAINS, uiDomain, docChannelDomain, relayMessageAgentToolsDomain].map(
        stoppedAtHandler
      ),
      {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        roomDeps: { rooms: harness.service },
        operatorDeps,
        runningServices: () => new Set(['relay', 'chat-connections']),
      } as never
    );
    const room = harness.service.createRoom(
      { kind: 'channel', title: 'launch', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    const boId = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    harness.store.bindRoomSession(room.id, boId, SEAT, new Date().toISOString());
    const guestId = harness.authors.resolve({
      kind: 'human',
      naturalKey: 'user:guest-account',
      displayName: 'Taylor',
    }).id;
    world = { room, boId, guestId };
    registerNotifyUserHold(() => operatorDeps);
    registerRoomWriteHolds({
      rooms: () => harness.service,
      isOwnerMadeAgent: () => true,
      channelScope: (documentId) =>
        documentId === 'doc-room' ? `room:${room.id}` : 'session:bo-own-chat',
      roomTurnOf: (sessionId) => (sessionId === SEAT ? room.id : undefined),
    });
  });

  afterEach(async () => {
    try {
      await harness.service.triggersIdle();
    } finally {
      registerRoomWriteHolds();
      resetCapabilityTierGate();
      resetPermissionGate();
      resetChosenTurns();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      harness.db.$client.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('runs the rule before the card’s words, so the card names what the rule settled on', async () => {
    let settledOn = 'nothing yet';
    registerMarkedHoldByInput('made_up.send', 'messages', () => {
      settledOn = 'the chat the rule found';
      return 'messages';
    });
    const describeApprovalChange = vi.fn(async () => `Sends to ${settledOn}.`);
    registry = composeRegistry(
      [
        {
          name: 'made_up',
          capabilities: [
            defineCapability({
              id: 'made_up.send',
              title: 'Send a made-up note',
              description: 'Sends a note.',
              tier: 'act',
              area: 'messages',
              input: z.object({}),
              output: z.unknown(),
              surfaces: { mcp: { toolName: 'made_up_send', servers: ['in-session'] } },
              describeApprovalChange,
              invoke: async () => ({}),
            }),
          ],
        },
      ],
      { logger: noopLogger }
    );
    expect(await gateAnswer('made_up.send', {}, 'someone-elses')).toMatchObject({
      status: 'approval_required',
    });
    expect(await describeApprovalChange.mock.results[0]!.value).toBe(
      'Sends to the chat the rule found.'
    );
    expect(JSON.stringify(approvals.listPending())).toContain('the chat the rule found');
  });

  it('has a case for every action that registers an input rule', () => {
    const registered = sourcesUnder(SRC).flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      return [
        ...source.matchAll(/(?<!function )\bregisterMarkedHoldByInput\(\s*(?:'([^']+)')?/g),
      ].map(
        // A rule registered under anything but a plain id can't be read here, so it fails.
        (match) => match[1] ?? `an id that is not a plain string in ${path.relative(SRC, file)}`
      );
    });
    expect(registered.sort()).toEqual([...Object.keys(CASES), ...Object.keys(HOME_ONLY)].sort());
  });

  it.each(
    Object.keys(HOME_ONLY).flatMap((id) => [
      [id, 'owner-linked'] as const,
      [id, 'someone-elses'] as const,
    ])
  )('%s is refused from another computer, even inside the team: %s', async (id, from) => {
    expect(await gateAnswer(id, HOME_ONLY[id]!(world), from)).toMatchObject({
      status: 'denied',
      approvable: false,
    });
    expect(approvals.listPending()).toEqual([]);
  });

  for (const [id, { capability, outside, inside }] of Object.entries(CASES)) {
    describe(id, () => {
      it('is filed under that gate id, with its rule registered', () => {
        expect(gateViewOf(registry.get(capability)!).id).toBe(id);
        expect(hasMarkedHoldByInput(id)).toBe(true);
      });

      it('waits for a person when it reaches outside the team from a computer someone else linked', async () => {
        addGuest();
        expect(await gateAnswer(capability, outside(world), 'someone-elses')).toMatchObject({
          status: 'approval_required',
          capabilityId: id,
        });
        expect(approvals.listPending()).toHaveLength(1);
      });

      it('is refused there when nobody can answer', async () => {
        addGuest();
        noteChosenTurn(SEAT, { asks: 'when-risky', reach: 'workspace' }, true);
        expect(await gateAnswer(capability, outside(world), 'someone-elses')).toMatchObject({
          status: 'denied',
          approvable: false,
        });
        expect(approvals.listPending()).toEqual([]);
      });

      it.each(['owner-linked', 'home'] as const)(
        'is decided as local from an unmarked turn: %s',
        async (from) => {
          addGuest();
          expect(await gateAnswer(capability, outside(world), from)).toBe('as local');
          expect(approvals.listPending()).toEqual([]);
        }
      );

      it('is decided as local inside the team, from a computer someone else linked', async () => {
        const call = (inside ?? outside)(world);
        expect(await gateAnswer(capability, call, 'someone-elses')).toBe('as local');
        expect(approvals.listPending()).toEqual([]);
      });
    });
  }
});

describe('row 8c of the wire table', () => {
  const OTHER = { ownerLinked: false };
  const act = (id: string, tier: 'observe' | 'act' | 'destructive' = 'act') => ({
    id,
    title: id,
    tier,
  });

  it('holds a call whose rule throws, and one with no call to read', () => {
    const rule = vi.fn(() => {
      throw new Error('could not read');
    });
    registerMarkedHoldByInput('made_up.throws', 'settings', rule);
    const action = act('made_up.throws');
    expect(wireRuleOf(action, OTHER)).toEqual({ kind: 'always-card' });
    expect(rule).not.toHaveBeenCalled();
    expect(wireRuleOf(action, OTHER, wireCallOf({ input: {} }))).toEqual({ kind: 'always-card' });
  });

  it('runs a rule once per call, and never for a computer the owner linked', () => {
    const rule = vi.fn(() => undefined);
    registerMarkedHoldByInput('made_up.once', 'settings', rule);
    const call = wireCallOf({ input: {}, sessionId: 'chat-1' });
    expect(wireRuleOf(act('made_up.once'), { ownerLinked: true }, call).kind).toBe('as-local');
    expect(rule).not.toHaveBeenCalled();
    expect(wireRuleOf(act('made_up.once'), OTHER, call).kind).toBe('as-local');
    expect(wireRuleOf(act('made_up.once'), OTHER, call).kind).toBe('as-local');
    expect(rule).toHaveBeenCalledTimes(1);
  });

  it('leaves the other rows as they are for an action with a rule that holds nothing', () => {
    for (const id of ['made_up.wipe', 'cloud.made_up', 'cloud.usage', 'mcp.test']) {
      registerMarkedHoldByInput(id, 'settings', () => undefined);
    }
    const call = wireCallOf({ input: {} });
    expect(wireRuleOf(act('made_up.wipe', 'destructive'), OTHER, call).kind).toBe('always-card');
    expect(wireRuleOf(act('cloud.made_up'), OTHER, call).kind).toBe('refused');
    expect(wireRuleOf(act('cloud.usage', 'observe'), OTHER, call).kind).toBe('refused');
    expect(wireRuleOf(act('mcp.test'), OTHER, call).kind).toBe('refused');
  });
});
