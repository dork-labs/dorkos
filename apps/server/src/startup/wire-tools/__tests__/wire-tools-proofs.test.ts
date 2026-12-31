/**
 * Step W12's done-when proofs for the home's tools server (spec
 * `space-computer-contract` §5.3 and §15, DOR-5291): what an agent computer's
 * list leaves out, how a reported outsider mark holds a later call (G6), and
 * how an unattended turn's call that always needs a card answers at once
 * (G18). Real `serve` calls over the real machine store, computer record and
 * placement, run record, registry and gate, and approval service; only Mesh's
 * folder list is a plain object handed in through the server's wiring.
 *
 * @vitest-environment node
 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { z } from 'zod';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { pinnableKey } from '../../../services/core/session-relay/channel.js';
import { HubComputerConnection } from '../../../services/core/hub-relay/computer-connection.js';
import { HomeComputers } from '../../../services/core/hub-relay/computer-status/home-computers.js';
import { HubRelayRegistry } from '../../../services/core/hub-relay/hub-relay-registry.js';
import { rawComputerOn } from '../../../services/core/hub-relay/__tests__/raw-computer.js';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/permission-enforcement.js';
import { HELD_IN_A_MARKED_TURN } from '../../../services/core/capabilities/marked-turn-holds.js';
import { handComputerRecordRule } from '../../../services/core/capabilities/wire/wire-table.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../services/core/agent-identity/agent-identity-service.js';
import type { WireToolsCall } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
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
import { createWireToolsServer } from '../wire-tools-server.js';
import { holdsEveryMark } from './marks-held.fixture.js';

const OWNER = 'acct_made_up_owner';
const SOMEONE_ELSE = 'acct_made_up_teammate';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
// A fresh chat per test: a reported mark is kept on the chat for the process (`noteReadMark`).
let CHAT = '';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EPOCH = '01BOOTEPOCH000000000000000';
const ORIGIN = 'https://home.example.test';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey = generateKeyPairSync('ed25519').privateKey;

// As startup does, once per process: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

/** A made-up action, on the hold list for this file only and never hub-owned. */
const HELD_ONLY = 'probe.held';
const holdList = HELD_IN_A_MARKED_TURN as Set<string>;
holdsEveryMark();
beforeAll(() => {
  holdList.add(HELD_ONLY);
});
afterAll(() => {
  holdList.delete(HELD_ONLY);
});

let db: Db;
let approvals: ApprovalService;
let ran: string[];
let hostId: string;
let runId: string;

/** A tool that records its run, under the gate id the wire table files it by. */
const tool = (
  id: `${string}.${string}`,
  toolName: string,
  tier: 'observe' | 'act' | 'destructive',
  area: 'settings' | 'packages' | null = null
) =>
  defineCapability({
    id,
    title: `Probe ${toolName}`,
    description: 'Does the named thing.',
    tier,
    area,
    input: z.object({ name: z.string() }),
    output: z.object({ done: z.string() }),
    surfaces: { mcp: { toolName, servers: ['in-session'] } },
    invoke: async (_deps, input) => {
      ran.push(`${toolName}:${(input as { name: string }).name}`);
      return { done: (input as { name: string }).name };
    },
  });

const registry = composeRegistry(
  [
    // Row 10: as local on both kinds of computer.
    {
      name: 'probe',
      capabilities: [
        tool('probe.read', 'probe_read', 'observe'),
        // Any other destructive action: held for a card on both kinds of computer.
        tool('probe.wipe', 'probe_wipe', 'destructive'),
        // On the hold list, not hub-owned: as local when the owner linked it, else always a card.
        tool(HELD_ONLY, 'probe_held', 'act'),
      ],
    },
    {
      name: 'permissions',
      capabilities: [
        // Bucket 3: refused on both.
        tool('permissions.change', 'probe_permissions_change', 'act'),
        // Bucket 1: as local when the owner linked it; refused otherwise.
        tool('permissions.request_access', 'probe_request_access', 'act'),
      ],
    },
    {
      name: 'operator',
      capabilities: [
        // Bucket 2: always a card when the owner linked it; refused otherwise.
        tool('operator.update_agent_config', 'probe_update_agent_config', 'act'),
        // A read whose answer marks nothing, so only a reported mark marks the turn (G6).
        tool('operator.config_get', 'probe_config_get', 'observe'),
        // Hub-owned and on the hold list: as local when the owner linked it; refused otherwise.
        tool('operator.config_patch', 'probe_config_patch', 'act', 'settings'),
      ],
    },
    // Hub-owned and on the hold list: as local when the owner linked it; refused otherwise.
    // Under its real area; the real one is also destructive with third-party consent, so it asks
    // unmarked too. Kept at `act` here so only the mark decides (G11).
    { name: 'mcp', capabilities: [tool('mcp.add', 'probe_mcp_add', 'act', 'packages')] },
  ],
  { logger: noopLogger }
);

/** The server as startup builds it; Mesh knows the one agent's folder on the home. */
const server = () =>
  createWireToolsServer({
    db,
    registry: () => registry,
    meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
    approvals,
  });

/** The computer the channel proved, for one call id. */
const computer = (callId = ulid(Date.now())) => ({
  hostId,
  bootId: BOOT,
  callId,
  agreed: ['tools.call.marks' as const],
  hold: () => true,
});

/** A `tools.call` for the agent's run, saying the computer raised no mark. */
const toolCall = (name: string, extra: Partial<WireToolsCall> = {}): WireToolsCall =>
  ({
    op: 'tools.call',
    agentId: AGENT,
    sessionId: CHAT,
    runId,
    tool: name,
    input: { name: 'ledger' },
    marks: {},
    ...extra,
  }) as WireToolsCall;

/** The names a `tools.list` for the agent's run answers. */
async function listedNames(): Promise<string[]> {
  const call = { op: 'tools.list', agentId: AGENT, sessionId: CHAT, runId } as WireToolsCall;
  const answer = (await server().serve(call, new AbortController().signal, computer())) as {
    tools: { name: string }[];
  };
  return answer.tools.map((one) => one.name).filter((name) => name.startsWith('probe_'));
}

/** Link the computer by `linkedBy`, place the agent on it, and start a run its boot owns. */
function linkAndRun(linkedBy: string): void {
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy,
    made: 'linked',
  });
  hostId = hostRefOf(record.id);
  new PlacementSync(db).place(AGENT, record.id, new Date().toISOString());
  const store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => AGENT_PATH }));
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, ownerEpoch: remoteRunOwner(hostId, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  runId = run.id;
}

beforeEach(async () => {
  CHAT = randomUUID();
  db = createTestDb();
  ran = [];
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  setComputerOwner(computerOwnerOver(() => OWNER));
  await initAgentIdentityService(db).mint({ agentPath: AGENT_PATH, displayName: 'Prober' });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
});

describe('an agent computer’s tools list (W12: lists no tool it would be refused)', () => {
  it('leaves out every tool refused on a computer the owner linked, and keeps the rest', async () => {
    linkAndRun(OWNER);
    expect((await listedNames()).sort()).toEqual([
      'probe_config_get',
      'probe_config_patch',
      'probe_held',
      'probe_mcp_add',
      'probe_read',
      'probe_request_access',
      'probe_update_agent_config',
      'probe_wipe',
    ]);
  });

  it('leaves out every tool refused on a computer someone else linked, and keeps the rest', async () => {
    linkAndRun(SOMEONE_ELSE);
    expect((await listedNames()).sort()).toEqual([
      'probe_config_get',
      'probe_held',
      'probe_read',
      'probe_wipe',
    ]);
  });
});

describe('a reported outsider mark (G6)', () => {
  it('holds the next call its mark would hold for a card, and runs nothing', async () => {
    linkAndRun(OWNER);
    // Unmarked, the held-list tool runs as it would locally.
    const unmarked = await server().serve(
      toolCall('probe_config_patch'),
      new AbortController().signal,
      computer()
    );
    expect(unmarked).toMatchObject({ ok: true });
    // A call reports the mark (a read that marks nothing itself), and the next call is held.
    const reported = await server().serve(
      toolCall('probe_config_get', { marks: { outsider: true } } as Partial<WireToolsCall>),
      new AbortController().signal,
      computer()
    );
    expect(reported).toMatchObject({ ok: true });
    const abort = new AbortController();
    const held = server().serve(toolCall('probe_config_patch'), abort.signal, computer());
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
    abort.abort();
    await held;
    expect(ran).toEqual(['probe_config_patch:ledger', 'probe_config_get:ledger']);
  });
});

describe('a bucket-2 call from an unattended turn (G18)', () => {
  it('gets the poll answer at once, with its card on the list, and runs nothing', async () => {
    linkAndRun(OWNER);
    const answer = await server().serve(
      toolCall('probe_update_agent_config', {
        turnFacts: { unattended: true, holdsConnection: false, mode: 'default' },
      } as Partial<WireToolsCall>),
      new AbortController().signal,
      computer()
    );
    // The poll answer: the gate's own approval-required payload, as a tool's output.
    expect(answer).toMatchObject({
      ok: true,
      output: expect.stringContaining('approval_required'),
    });
    expect(approvals.listPending()).toHaveLength(1);
    expect(ran).toEqual([]);
  });
});

/** A trusted install whose agent allows mcp.add: nothing but the wire's rules asks. */
const TRUSTED_GATE = {
  readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
  readAgentPermissions: async () => ({ actions: { 'mcp.add': 'allowed' } }),
  arrivalPending: () => false,
} as never;

describe('mcp.add and a destructive call over the wire (G11)', () => {
  it('G11: mcp.add from a computer the owner linked runs as local, and an outsider mark holds it for a card', async () => {
    linkAndRun(OWNER);
    // The agent's own level allows it, so only the mark can hold it.
    initPermissionGate(TRUSTED_GATE);
    const signal = new AbortController().signal;
    expect(await server().serve(toolCall('probe_mcp_add'), signal, computer())).toMatchObject({
      ok: true,
    });
    expect(approvals.listPending()).toHaveLength(0);
    // The computer reports the mark on a read; the next mcp.add waits for a person.
    const marked = { marks: { outsider: true } } as Partial<WireToolsCall>;
    await server().serve(toolCall('probe_config_get', marked), signal, computer());
    const abort = new AbortController();
    const held = server().serve(toolCall('probe_mcp_add'), abort.signal, computer());
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
    expect(approvals.listPending()[0]).toMatchObject({ capabilityId: 'mcp.add' });
    abort.abort();
    await held;
    expect(ran).toEqual(['probe_mcp_add:ledger', 'probe_config_get:ledger']);
  });

  it('G11: mcp.add from a computer someone else linked is refused, runs nothing and raises no card', async () => {
    linkAndRun(SOMEONE_ELSE);
    const answer = await server().serve(
      toolCall('probe_mcp_add'),
      new AbortController().signal,
      computer()
    );
    expect(answer).toMatchObject({ ok: false });
    expect(approvals.listPending()).toHaveLength(0);
    expect(ran).toEqual([]);
  });

  it('G11: a destructive call from a computer someone else linked is held for a card too', async () => {
    linkAndRun(SOMEONE_ELSE);
    // At a level that would run it unasked on the home, the wire still holds it for a card.
    initPermissionGate(TRUSTED_GATE);
    const abort = new AbortController();
    const held = server().serve(toolCall('probe_wipe'), abort.signal, computer());
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
    expect(ran).toEqual([]);
    abort.abort();
    await held;
    expect(ran).toEqual([]);
  });
});

describe('a repeat of a held call (D2)', () => {
  it('D2: joins the held call: one card, the tool runs once, and both copies get the same answer', async () => {
    linkAndRun(OWNER);
    const features = [
      'tools.call',
      'tools.call.run',
      'tools.call.marks',
      'computer.status',
      'computer.status.runs',
    ];
    const wire = new Wire();
    const home = new HomeComputers(new HubRelayRegistry(() => Date.now()), {
      steady: () => Date.now(),
      wall: () => Date.now(),
    });
    const tools = server();
    new HubComputerConnection({
      socket: wire.hub,
      computer: { computerId: 'box-made-up', computerKey: pinnableKey(computerKey), hostId },
      signer: { sign: (data: Uint8Array) => sign(null, data, hubKey), origin: ORIGIN },
      home,
      role: 'agent-computer',
      agentComputers: () => true,
      calls: {
        features,
        serve: (call: unknown, signal: AbortSignal, caller: unknown) =>
          tools.serve(call as WireToolsCall, signal, caller as never),
      },
      onOpen: (opened: Parameters<typeof home.registry.proved>[0]) => home.registry.proved(opened),
    } as never);
    const raw = rawComputerOn(wire.computer, [...SESSION_RELAY_FEATURES, ...features], {
      computerId: 'box-made-up',
      hubOrigin: ORIGIN,
      hubKey: pinnableKey(hubKey),
      computerKey,
    });
    wire.pump();
    raw.send({ type: 'call', id: BOOT, call: { op: 'computer.status', runs: statusOf(BOOT) } });
    const results = (id: string) =>
      raw.received.filter((frame) => frame.type === 'call.result' && frame.id === id);
    await vi.waitFor(() => {
      wire.pump();
      expect(results(BOOT)).toHaveLength(1);
    });
    const callId = ulid(Date.now());
    const frame = { type: 'call', id: callId, call: toolCall('probe_wipe') };
    raw.send(frame);
    await vi.waitFor(() => {
      wire.pump();
      expect(approvals.listPending()).toHaveLength(1);
    });
    // Sent again while it waits for the person, as after a dropped connection.
    raw.send(frame);
    for (let round = 0; round < 50; round += 1) {
      wire.pump();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(approvals.listPending()).toHaveLength(1);
    expect(ran).toEqual([]);
    approvals.grant(approvals.listPending()[0]!.approvalId);
    await vi.waitFor(() => {
      wire.pump();
      expect(results(callId)).toHaveLength(2);
    });
    const [first, second] = results(callId) as { body?: unknown }[];
    expect(first!.body).toMatchObject({ ok: true });
    expect(second!.body).toEqual(first!.body);
    expect(ran).toEqual(['probe_wipe:ledger']);
  });
});

/** A computer's first status, naming its boot and nothing running. */
function statusOf(bootId: string) {
  return {
    bootId,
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
