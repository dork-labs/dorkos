/**
 * A home with one agent placed on a linked agent computer, and that agent's one Telegram group,
 * for tests of `relay_notify_user` over the wire. Real: the sealed channel and its features, the
 * home's own call server, the tools server, the run record, the mark store, the gate, the
 * approval service and the notify hold. Stand-ins: the socket pair, Mesh's folder list and the
 * relay's publish, which is where a message would leave for Telegram.
 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../services/core/agent-identity/agent-identity-service.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type CapabilityRegistry,
} from '../../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/permission-enforcement.js';
import { handComputerRecordRule } from '../../../services/core/capabilities/wire/wire-table.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import { HubComputerConnection } from '../../../services/core/hub-relay/computer-connection.js';
import { HomeComputers } from '../../../services/core/hub-relay/computer-status/home-computers.js';
import { HubRelayRegistry } from '../../../services/core/hub-relay/hub-relay-registry.js';
import { HOME_CALLS } from '../../../services/core/hub-relay/relay-endpoint.js';
import { setWireToolsServer } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { rawComputerOn } from '../../../services/core/hub-relay/__tests__/raw-computer.js';
import { runningServicesOf } from '../../../services/core/self-description/running-services.js';
import { pinnableKey } from '../../../services/core/session-relay/channel.js';
import { resetLiveOutsiderTurns } from '../../../services/core/turn-power/live-outsider-turns.js';
import { deliverOverRelay } from '../../../services/notifications/channels/relay.js';
import { relayMessageAgentToolsDomain } from '../../../services/relay/agent-tools/relay-message-capabilities.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  PlacementSync,
  installSpaceComputerStore,
  writesComputerRecord,
} from '../../../services/space-computers/index.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { registerNotifyUserHold } from '../../steps/capability-wiring/notify-user-hold.js';
import { createWireToolsServer } from '../wire-tools-server.js';

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/juno';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const ORIGIN = 'https://home.example.test';
const CHANNEL = 'box-made-up';
/** The subject a message to Juno's group leaves on. */
export const GROUP_SUBJECT = 'relay.human.telegram.tg-1.-900';
/** The subject a message to Juno's newer group leaves on, once it spoke ({@link NotifyWireWorld}). */
export const NEWER_GROUP_SUBJECT = 'relay.human.telegram.tg-1.-901';
/** The account that linked the computer when the space's owner did not. */
export const SOMEONE_ELSE = 'acct_made_up_teammate';

const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey = generateKeyPairSync('ed25519').privateKey;

// As startup does, once per process: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

/** The answer to one `tools.call`, as its frame carries it. */
interface WireAnswer {
  ok: boolean;
  output?: unknown;
  code?: string;
  message?: string;
}

/** Everything a test needs of the home and its one computer. */
export interface NotifyWireWorld {
  db: Db;
  approvals: ApprovalService;
  registry: CapabilityRegistry;
  chat: string;
  runId: string;
  /** The computer record's reference. */
  hostId: string;
  /** Whether the run's stored marks carry the outsider mark. */
  runIsMarked(): boolean;
  /** A second group speaks, so it is the most recent chat from now on. */
  newerGroupSpeaks(): void;
  /** Every message that left for a chat app. */
  publish: ReturnType<typeof vi.fn>;
  /** Every message posted in Juno's own direct message with the owner inside DorkOS. */
  dmPost: ReturnType<typeof vi.fn>;
  /** The computer says something, so the home keeps its connection: a cancel of no call. */
  speak(): void;
  /** Move frames and let the home work, once. */
  turnOver(): Promise<void>;
  /** Send `relay_notify_user` from the computer; `answer()` is its result once it settled. */
  notify(fields?: Record<string, unknown>, message?: string): { answer(): WireAnswer | undefined };
}

/** Juno's groups, by chat id, and when each last spoke; the most recent one gets a message. */
type GroupClock = Map<string, number>;

/** Juno's tools: relay runs, and the Telegram groups she may start conversations in. */
function toolDeps(
  { publish, dmPost }: Pick<NotifyWireWorld, 'publish' | 'dmPost'>,
  groups: GroupClock
): AgentToolDeps {
  const bindings = [
    { id: '00000000-0000-4000-8000-00000000000b', chatId: '-900', label: 'Team chat' },
    { id: '00000000-0000-4000-8000-00000000000c', chatId: '-901', label: 'Newer chat' },
  ].map((one) => ({
    ...one,
    adapterId: 'tg-1',
    agentId: AGENT,
    platformChatType: 'group',
    canInitiate: true,
    enabled: true,
  }));
  return {
    relayCore: { publish },
    notifyDm: {
      rooms: {
        createRoom: () => ({ id: 'room-made-up' }),
        post: dmPost,
        workSpace: () => ({ private: true }),
      },
      authors: { resolveAgent: () => ({ id: 'author-juno' }) },
      mesh: { getProjectPath: () => AGENT_PATH, get: () => ({ name: 'juno' }) },
      operatorAuthorId: () => 'author-owner',
      logger: noopLogger,
    },
    meshCore: {
      getSubjectByPath: () => ({ subject: 'relay.agent.juno', agentId: AGENT }),
      get: () => undefined,
    },
    relayReach: {
      deliverOverRelay: (input: never, reach: object) =>
        deliverOverRelay(input, { ...reach, isRelayEnabled: () => true } as never),
      noteBeatBypass: () => {},
      notifyAgentNote: () => {},
    },
    bindingStore: { getAll: () => bindings },
    bindingRouter: {
      getSessionsByBinding: (id: string) =>
        bindings.flatMap((one) => {
          const at = groups.get(one.chatId);
          return one.id === id && at !== undefined
            ? [
                {
                  scope: 'chat',
                  chatId: one.chatId,
                  sessionId: `s-${one.chatId}`,
                  lastActivityAt: at,
                },
              ]
            : [];
        }),
    },
    adapterManager: {
      // The owner is the only approver, so nothing but the group decides the target.
      listAdapters: () => [
        { config: { id: 'tg-1', type: 'telegram', config: { approverAllowlist: '555' } } },
      ],
    },
  } as unknown as AgentToolDeps;
}

/** The relay registry over Juno's tools, its running services read as boot reads them. */
function relayRegistry(operatorDeps: AgentToolDeps): CapabilityRegistry {
  const deps = { logger: noopLogger, operatorDeps };
  return composeRegistry([relayMessageAgentToolsDomain], {
    ...deps,
    runningServices: () => runningServicesOf(deps as never),
  } as never);
}

/**
 * Open the world: the computer linked and connected over the real handshake, Juno placed on it,
 * and her run live there.
 *
 * @param options - `without`: features the computer does not name; `linkedBy`: the account that
 *   linked it, the space's owner by default; `quiet`: no group ever spoke, so no chat resolves.
 */
export async function openNotifyWireWorld(
  options: { without?: readonly string[]; linkedBy?: string; quiet?: true } = {}
): Promise<NotifyWireWorld> {
  const db = createTestDb();
  const approvals = new ApprovalService(db);
  const publish = vi.fn(async () => ({ deliveredTo: 1 }));
  const dmPost = vi.fn(() => ({ id: 'entry-made-up' }));
  const groups: GroupClock = new Map(options.quiet ? [] : [['-900', 1]]);
  const deps = toolDeps({ publish, dmPost }, groups);
  const registry = relayRegistry(deps);
  initCapabilityTierGate({ approvals });
  // Juno's own level allows messages, so nothing but the mark can hold one.
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
    arrivalPending: () => false,
  } as never);
  registerNotifyUserHold(() => deps);
  setComputerOwner(computerOwnerOver(() => OWNER));
  await initAgentIdentityService(db).mint({ agentPath: AGENT_PATH, displayName: 'Juno' });

  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: CHANNEL,
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: options.linkedBy ?? OWNER,
    made: 'linked',
  });
  const hostId = hostRefOf(record.id);
  new PlacementSync(db).place(AGENT, record.id, new Date().toISOString());
  // A fresh chat per test: a read mark is kept on its chat for the process.
  const chat = randomUUID();
  const runs = installRunRecord(db, {
    epoch: '01BOOTEPOCH000000000000000',
    ownerHolds: () => true,
  });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => AGENT_PATH }));
  const run = runs.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, ownerEpoch: remoteRunOwner(hostId, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  setWireToolsServer(
    createWireToolsServer({
      db,
      registry: () => registry,
      meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
      approvals,
    })
  );

  const wire = new Wire();
  const home = new HomeComputers(new HubRelayRegistry(() => Date.now()), {
    steady: () => Date.now(),
    wall: () => Date.now(),
  });
  new HubComputerConnection({
    socket: wire.hub,
    computer: { computerId: CHANNEL, computerKey: pinnableKey(computerKey), hostId },
    signer: { sign: (data: Uint8Array) => sign(null, data, hubKey), origin: ORIGIN },
    home,
    role: 'agent-computer',
    agentComputers: () => true,
    calls: HOME_CALLS,
    onOpen: (opened: Parameters<typeof home.registry.proved>[0]) => home.registry.proved(opened),
  } as never);
  const named = HOME_CALLS.features.filter((one) => !options.without?.includes(one));
  const raw = rawComputerOn(wire.computer, [...SESSION_RELAY_FEATURES, ...named], {
    computerId: CHANNEL,
    hubOrigin: ORIGIN,
    hubKey: pinnableKey(hubKey),
    computerKey,
  });
  wire.pump();
  const result = (id: string) =>
    raw.received.find((frame) => frame.type === 'call.result' && frame.id === id) as
      { ok: boolean; body?: WireAnswer; error?: { code: string } } | undefined;
  raw.send({ type: 'call', id: BOOT, call: { op: 'computer.status', runs: firstStatus() } });
  await vi.waitFor(() => {
    wire.pump();
    if (!result(BOOT)?.ok) throw new Error('the computer’s status was not taken yet');
  });

  return {
    db,
    approvals,
    registry,
    chat,
    runId: run.id,
    hostId,
    runIsMarked: () => runCarriesOutsiderMark(runs, run.id),
    newerGroupSpeaks: () => void groups.set('-901', 2),
    publish,
    dmPost,
    speak: () => {
      raw.send({ type: 'cancel', id: ulid(Date.now()) });
      wire.pump();
    },
    turnOver: async () => {
      wire.pump();
      await new Promise((resolve) => setImmediate(resolve));
      wire.pump();
    },
    notify: (fields = {}, message = 'The numbers are ready.') => {
      const id = ulid(Date.now());
      raw.send({
        type: 'call',
        id,
        call: {
          op: 'tools.call',
          agentId: AGENT,
          sessionId: chat,
          runId: run.id,
          tool: 'relay_notify_user',
          input: { message },
          ...fields,
        },
      });
      return {
        answer: () => {
          const frame = result(id);
          if (!frame) return undefined;
          return frame.body ?? { ok: false, code: frame.error?.code ?? 'unknown' };
        },
      };
    },
  };
}

/** The longest a call may take to settle once nothing is left to wait for. */
const BOUND_MS = 2_000;

/** A call's answer, within the bound. */
export async function settled(
  world: NotifyWireWorld,
  call: ReturnType<NotifyWireWorld['notify']>
): Promise<WireAnswer> {
  return vi.waitFor(
    async () => {
      await world.turnOver();
      const answer = call.answer();
      if (!answer) throw new Error('the call has not settled');
      return answer;
    },
    { timeout: BOUND_MS, interval: 5 }
  );
}

/** The one card on the home's list, once it is there. */
export async function cardAtHome(world: NotifyWireWorld) {
  return vi.waitFor(
    async () => {
      await world.turnOver();
      const [card, ...more] = world.approvals.listPending();
      if (!card || more.length > 0) throw new Error('not one card yet');
      return card;
    },
    { timeout: BOUND_MS, interval: 5 }
  );
}

/** Juno sends a message from another chat of hers, in an unmarked turn on the home itself. */
export async function callOnTheHome(world: NotifyWireWorld, message: string): Promise<unknown> {
  const identity = { agentPath: AGENT_PATH, displayName: 'Juno', createdAt: '2026-01-01' };
  return world.registry.invoke(
    'relay.notify_user',
    { message },
    { identity, sessionId: randomUUID(), mcpServer: 'in-session' }
  );
}

/** Put back every process-wide seam {@link openNotifyWireWorld} filled. */
export function closeNotifyWireWorld(): void {
  setWireToolsServer(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
  resetLiveOutsiderTurns();
}

/** A computer's first status: its boot, and nothing running. */
function firstStatus() {
  return {
    bootId: BOOT,
    bootKey: 'K'.repeat(43),
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [],
    outboxFull: false,
  };
}
