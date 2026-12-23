/**
 * The home's tools server for agent computers, end to end (spec
 * `space-computer-contract` §5.3, step W12, DOR-5712): real `tools.call` calls
 * through `serve`, over the real machine store, computer record and placement,
 * run record, registry and gate, approval service and stored answers. Only
 * Mesh's folder list is a plain object handed in through the server's wiring.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { z } from 'zod';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/index.js';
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

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const OLD_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const EPOCH = '01BOOTEPOCH000000000000000';

// As startup does, once per process: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

let db: Db;
let approvals: ApprovalService;
let ran: string[];
let hostId: string;
let runId: string;

const registry = composeRegistry(
  [
    {
      name: 'probe',
      capabilities: [
        defineCapability({
          id: 'probe.read',
          title: 'Read the thing',
          description: 'Reads the named thing.',
          tier: 'observe',
          area: null,
          input: z.object({ name: z.string() }),
          output: z.object({ read: z.string() }),
          surfaces: { mcp: { toolName: 'probe_read', servers: ['in-session'] } },
          invoke: async (_deps, input) => {
            ran.push(`read:${(input as { name: string }).name}`);
            return { read: (input as { name: string }).name };
          },
        }),
        defineCapability({
          id: 'probe.destroy',
          title: 'Destroy the thing',
          description: 'Deletes the named thing.',
          tier: 'destructive',
          area: null,
          input: z.object({ name: z.string() }),
          output: z.object({ deleted: z.string() }),
          surfaces: { mcp: { toolName: 'probe_destroy', servers: ['in-session'] } },
          invoke: async (_deps, input) => {
            ran.push(`destroy:${(input as { name: string }).name}`);
            return { deleted: (input as { name: string }).name };
          },
        }),
      ],
    },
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

/** A `tools.call` for the agent's run. */
const toolCall = (tool: string, name: string): WireToolsCall => ({
  op: 'tools.call',
  agentId: AGENT,
  sessionId: CHAT,
  runId,
  tool,
  input: { name },
});

/** The computer the channel proved, on `bootId`, for one call id. */
const computer = (callId = ulid(Date.now()), bootId = BOOT) => ({
  hostId,
  bootId,
  callId,
  agreed: [],
  hold: () => true,
});

beforeEach(async () => {
  db = createTestDb();
  ran = [];
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  // The space's owner linked the computer, and the agent is placed on it.
  setComputerOwner(computerOwnerOver(() => OWNER));
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: OWNER,
    made: 'linked',
  });
  hostId = hostRefOf(record.id);
  new PlacementSync(db).place(AGENT, record.id, new Date().toISOString());
  // The agent as the home knows it.
  await initAgentIdentityService(db).mint({ agentPath: AGENT_PATH, displayName: 'Prober' });
  // A live run of the chat, owned by the computer's boot.
  const store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => AGENT_PATH }));
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, ownerEpoch: remoteRunOwner(hostId, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  runId = run.id;
});

afterEach(() => {
  resetCapabilityTierGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
});

describe('a tools call from an agent computer', () => {
  it('runs an allowed tool once and answers with its output', async () => {
    const answer = await server().serve(
      toolCall('probe_read', 'ledger'),
      new AbortController().signal,
      computer()
    );
    expect(answer).toEqual({ ok: true, output: expect.stringContaining('ledger') });
    expect(ran).toEqual(['read:ledger']);
  });

  it('refuses a call from an earlier boot of the computer, runs nothing and writes nothing', async () => {
    const answer = await server().serve(
      toolCall('probe_read', 'ledger'),
      new AbortController().signal,
      computer(ulid(Date.now()), OLD_BOOT)
    );
    expect(answer).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expect(db.select().from(wireReceipts).all()).toEqual([]);
  });

  it('holds a destructive call for a card, and a cancel withdraws the card and runs nothing', async () => {
    const abort = new AbortController();
    const answer = server().serve(
      toolCall('probe_destroy', 'production'),
      abort.signal,
      computer()
    );
    await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1));
    expect(ran).toEqual([]);
    abort.abort();
    await answer;
    expect(approvals.listPending()).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('answers a repeat of an answered call with the same stored answer and runs nothing', async () => {
    const same = computer();
    const first = await server().serve(
      toolCall('probe_read', 'ledger'),
      new AbortController().signal,
      same
    );
    // A fresh server, as after a restart: the answer can only come from the stored row.
    const again = await server().serve(
      toolCall('probe_read', 'ledger'),
      new AbortController().signal,
      same
    );
    expect(first).toMatchObject({ ok: true });
    expect(again).toEqual(first);
    expect(ran).toEqual(['read:ledger']);
  });

  it('lists the kit tools only to a computer that agreed kit.call (§5.1)', async () => {
    const kit = createWireToolsServer({
      db,
      registry: () => registry,
      meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
      approvals,
      isKitTool: (name) => name === 'probe_read',
    });
    const list: WireToolsCall = { op: 'tools.list', agentId: AGENT, sessionId: CHAT, runId };
    const names = async (agreed: AgentComputerFeature[]) => {
      const answer = await kit.serve(list, new AbortController().signal, {
        ...computer(),
        agreed,
      });
      return (answer as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    };
    const withKit = await names(['kit.call']);
    expect(withKit).toContain('probe_read');
    expect(await names([])).toEqual(withKit.filter((name) => name !== 'probe_read'));
  });
});
