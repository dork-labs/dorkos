/**
 * The home's tools server for agent computers, end to end (spec
 * `space-computer-contract` §5.3, step W12, DOR-5712): real `tools.call` calls
 * through `serve`, over the real machine store, computer record and placement,
 * run record, registry and gate, approval service and stored answers. Only
 * Mesh's folder list is a plain object handed in through the server's wiring.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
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
import {
  installRemoteRunRules,
  type RemoteRunRules,
} from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { createWireToolsServer } from '../wire-tools-server.js';
import { kitDomain } from '../../../services/core/capabilities/kit/kit-capabilities.js';
import {
  KitImageResult,
  createInProcessKitRunner,
  defineKitTool,
  type KitRunner,
} from '../../../services/core/capability-kit/capability-kit.js';
import { KitServer } from '../../../services/core/session-relay/wire-clients/kit-server.js';
import {
  sendKitCall,
  type KitSenderDeps,
} from '../../../services/core/hub-relay/kit-sender/kit-sender.js';
import { RELAY_COMPUTER_OFFLINE } from '../../../services/core/hub-relay/relay-call-errors.js';
import { AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES } from '@dorkos/shared/session-relay-agent-computer';
import type { KitCallRequest } from '@dorkos/shared/wire/kit';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { coreAgentToolsDomain } from '../../../services/core/operator/agent-tools/core-agent-capabilities.js';
import { chatCountKitTool } from '../../../services/session/running-chats/chat-count-kit-tool.js';
import { createCoreToolReach } from '../../agent-tool-reach/core-tool-reach.js';
import { isKitTool } from '../../steps/capability-wiring/kit-wiring.js';
import { holdsEveryMark } from './marks-held.fixture.js';

/** One live connection, as the kit sender reads it from its deps. */
type KitCallChannel = NonNullable<ReturnType<KitSenderDeps['connection']>>;

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
// A fresh chat per test: a mark a call leaves is kept on its chat for the process.
let CHAT = '';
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
          id: 'probe.write',
          title: 'Write the thing',
          description: 'Writes the named thing.',
          tier: 'act',
          area: null,
          input: z.object({ name: z.string() }),
          output: z.object({ wrote: z.string() }),
          surfaces: { mcp: { toolName: 'probe_write', servers: ['in-session'] } },
          invoke: async (_deps, input) => {
            ran.push(`write:${(input as { name: string }).name}`);
            return { wrote: (input as { name: string }).name };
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

holdsEveryMark();
beforeEach(async () => {
  CHAT = randomUUID();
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

  it.each([
    { what: 'its marks have not arrived', keeps: true },
    { what: 'the home restarted and has signed the run no rules yet', keeps: false },
    { what: 'the home keeps no rules at all', keeps: null },
  ])('keeps an answer back while $what, and gives it to a repeat once they have', async (at) => {
    let there = false;
    const rules = { keeps: () => at.keeps || there, marksArrived: async () => there };
    installRemoteRunRules(at.keeps === null ? null : (rules as unknown as RemoteRunRules));
    const same = computer();
    const ask = () =>
      server().serve(toolCall('probe_read', 'ledger'), new AbortController().signal, same);
    const early = [await ask(), await ask()];
    there = true;
    installRemoteRunRules(rules as unknown as RemoteRunRules);
    const again = await ask();
    installRemoteRunRules(null);
    for (const one of early) {
      expect(one).toMatchObject({ ok: false, code: 'call_answer_withheld' });
      expect(JSON.stringify(one)).not.toContain('ledger');
    }
    expect(again).toMatchObject({ ok: true, output: expect.stringContaining('ledger') });
    expect(ran).toEqual(['read:ledger']);
  });

  it('writes once when a call whose answer was held back is made again, and says it ran', async () => {
    let there = false;
    installRemoteRunRules({
      keeps: () => true,
      marksArrived: async () => there,
    } as unknown as RemoteRunRules);
    const same = computer();
    const ask = () =>
      server().serve(toolCall('probe_write', 'ledger'), new AbortController().signal, same);
    const held = await ask();
    there = true;
    const again = await ask();
    installRemoteRunRules(null);
    expect(held).toMatchObject({ ok: false, message: expect.stringMatching(/ran.*held.*Don’t/) });
    expect(again).toMatchObject({ ok: true, output: expect.stringContaining('wrote') });
    expect(ran).toEqual(['write:ledger']);
  });

  it('hands over an answer that brought no mark after a restart, before any rules are signed', async () => {
    installRemoteRunRules({
      keeps: () => false,
      marksArrived: async () => false,
    } as unknown as RemoteRunRules);
    const answer = await server().serve(
      toolCall('no_such_tool', 'ledger'),
      new AbortController().signal,
      computer()
    );
    installRemoteRunRules(null);
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toMatchObject({ code: 'call_answer_withheld' });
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

  it('sends a computer-side kit tool back as kit.call: it runs there once across a drop, and its picture stays inside the bound (D10, O6)', async () => {
    let computerRuns = 0;
    const snap = defineKitTool({
      id: 'snap.take',
      title: 'Take a snapshot',
      description: 'Takes a snapshot on the computer.',
      tier: 'observe',
      area: null,
      input: z.object({}),
      output: z.object({ taken: z.boolean() }),
      surfaces: { mcp: { toolName: 'snap_take', servers: ['in-session'] } },
      run: async () => {
        computerRuns += 1;
        return new KitImageResult({ mimeType: 'image/png', data: 'iVBORw0KGgo=' }, { taken: true });
      },
    });
    // The computer's side: its own kit runner behind its kit server, and its own placement.
    const placedHome = '/data/made-up/agent-computer/agents/prober/home';
    const kit = new KitServer(
      createInProcessKitRunner([snap], { logger: noopLogger }),
      (name) => (name === 'snap_take' ? 'snap.take' : undefined),
      (agentId) => (agentId === AGENT ? { homePath: placedHome, name: 'Prober' } : undefined)
    );
    // The home's in-process runner, which a forwarded call must never reach.
    const home: KitRunner = {
      runs: () => true,
      call: async () => {
        ran.push('home:snap');
        return { ok: true, output: { taken: false } };
      },
    };
    const kitRegistry = composeRegistry([kitDomain('snap', [snap], home)], { logger: noopLogger });
    // The first connection drops once the call is sent; the same boot comes back.
    const sent: KitCallRequest[] = [];
    const listeners = new Set<(channel: KitCallChannel) => void>();
    const channel = (drops: boolean): KitCallChannel => ({
      computerId: 'box-made-up',
      bootId: BOOT,
      kitCall: (request) => {
        sent.push(request);
        const outcome = kit.outcomeOf(request);
        if (!drops) return outcome.then((body) => ({ ok: true, body }));
        setTimeout(() => [...listeners].forEach((listener) => listener(channel(false))), 0);
        return Promise.resolve({ ok: false, error: RELAY_COMPUTER_OFFLINE });
      },
    });
    const first = channel(true);
    const wire = createWireToolsServer({
      db,
      registry: () => kitRegistry,
      meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
      approvals,
      isKitTool: (name) => name === 'snap_take',
      sendKitCall: (_hostId, request, signal) =>
        sendKitCall(
          {
            connection: () => first,
            onPromoted: (listener) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            onDrop: () => () => undefined,
          },
          'box-made-up',
          request,
          signal
        ),
    });
    const answer = await wire.serve(toolCall('snap_take', 'x'), new AbortController().signal, {
      ...computer(),
      agreed: ['kit.call', 'tools.call.images'],
    });
    expect(answer).toMatchObject({
      ok: true,
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    });
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES);
    // Sent twice with one callId, run once, on the computer only. No home path crossed (S8).
    expect(sent).toHaveLength(2);
    expect(sent[1]!.callId).toBe(sent[0]!.callId);
    expect(sent[0]).toMatchObject({ tool: 'snap_take', agentId: AGENT, sessionId: CHAT, runId });
    expect(sent.map((request) => request.callerFacts)).toEqual([
      { agentLive: true },
      { agentLive: true },
    ]);
    expect(JSON.stringify(sent)).not.toContain(AGENT_PATH);
    expect(computerRuns).toBe(1);
    expect(ran).toEqual([]);
    // A computer that did not agree kit.call, naming the kit tool anyway: refused, run nowhere.
    const older = await wire.serve(toolCall('snap_take', 'x'), new AbortController().signal, {
      ...computer(),
      agreed: ['tools.call.images'],
    });
    expect(older).toMatchObject({ ok: false, code: 'needs_update' });
    expect(sent).toHaveLength(2);
    expect(computerRuns).toBe(1);
    expect(ran).toEqual([]);
  });
  it('answers get_session_count on the home, as before the kit, whether or not the computer agreed kit.call', async () => {
    const folder = '/projects/prober';
    const homeCounts = vi.fn(async () => [{ runtime: 'claude-code', count: 2, complete: true }]);
    const runner = createInProcessKitRunner([chatCountKitTool], {
      logger: noopLogger,
      chatCountDeps: { listSessions: homeCounts },
    });
    const operatorDeps = {
      transcriptReader: { listSessions: homeCounts },
      defaultCwd: '/made-up/tmp',
      dorkHome: '/made-up/home',
      coreReach: createCoreToolReach(),
    } as unknown as AgentToolDeps;
    const countRegistry = composeRegistry([coreAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps,
      kit: { runner },
    });
    const sent: KitCallRequest[] = [];
    const wire = createWireToolsServer({
      db,
      registry: () => countRegistry,
      meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
      approvals,
      // The real list of wire kit tools, as startup wires it.
      isKitTool,
      sendKitCall: async (_hostId, request) => {
        sent.push(request);
        return { ok: true, body: { ok: false, code: 'kit_failed', message: 'Not here.' } };
      },
    });
    const count: WireToolsCall = {
      op: 'tools.call',
      agentId: AGENT,
      sessionId: CHAT,
      runId,
      tool: 'get_session_count',
      input: { cwd: folder },
    };
    for (const agreed of [[], ['kit.call']] as AgentComputerFeature[][]) {
      const answer = await wire.serve(count, new AbortController().signal, {
        ...computer(),
        agreed,
      });
      expect(answer).toMatchObject({ ok: true, output: expect.stringContaining('"count": 2') });
    }
    // Counted on the home both times; nothing went to the computer, no folder crossed.
    expect(homeCounts).toHaveBeenCalledTimes(2);
    expect(homeCounts).toHaveBeenCalledWith(folder);
    expect(sent).toEqual([]);
  });

  it('answers a kit tool whose answer is past the output bound kit_answer_too_large, never cut (O6)', async () => {
    const big = defineKitTool({
      id: 'big.read',
      title: 'Read a big thing',
      description: 'Reads a big thing on the computer.',
      tier: 'observe',
      area: null,
      input: z.object({}),
      output: z.string(),
      surfaces: { mcp: { toolName: 'big_read', servers: ['in-session'] } },
      run: async () => 'x'.repeat(AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES + 1),
    });
    const kit = new KitServer(
      createInProcessKitRunner([big], { logger: noopLogger }),
      (name) => (name === 'big_read' ? 'big.read' : undefined),
      (agentId) => (agentId === AGENT ? { homePath: '/data/made-up/home' } : undefined)
    );
    const home: KitRunner = { runs: () => true, call: async () => ({ ok: true, output: '' }) };
    const wire = createWireToolsServer({
      db,
      registry: () => composeRegistry([kitDomain('big', [big], home)], { logger: noopLogger }),
      meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
      approvals,
      isKitTool: (name) => name === 'big_read',
      sendKitCall: async (_hostId, request) => ({ ok: true, body: await kit.outcomeOf(request) }),
    });
    const answer = await wire.serve(toolCall('big_read', 'x'), new AbortController().signal, {
      ...computer(),
      agreed: ['kit.call'],
    });
    expect(answer).toMatchObject({ ok: false, code: 'kit_answer_too_large' });
  });
});
