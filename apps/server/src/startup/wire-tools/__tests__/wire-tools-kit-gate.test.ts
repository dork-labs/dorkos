/**
 * A kit tool the home's gate does not let through (spec `space-computer-contract`
 * §5.4, step W13; Security S2): a `tools.call` that names a computer-side kit
 * tool is gated on the home first, and only a call the gate allows goes back to
 * the computer as `kit.call`. A card the person turns down, and a held call the
 * computer gives up, send no `kit.call` frame and answer the `tools.call` with
 * the refusal. The gate, the approval service, the run record and the wire tools
 * server are real; only the frame sender is a fake, at the wire's edge.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { z } from 'zod';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { KitCallRequest } from '@dorkos/shared/wire/kit';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/index.js';
import { handComputerRecordRule } from '../../../services/core/capabilities/wire/wire-table.js';
import { kitDomain } from '../../../services/core/capabilities/kit/kit-capabilities.js';
import {
  defineKitTool,
  type KitRunner,
} from '../../../services/core/capability-kit/capability-kit.js';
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
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EPOCH = '01BOOTEPOCH000000000000000';

// As startup does, once per process: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

let db: Db;
let approvals: ApprovalService;
let hostId: string;
let runId: string;
/** Every `kit.call` frame that left for the computer. */
let sent: KitCallRequest[];
/** Every run of the tool on the home, which a kit tool must never have. */
let homeRuns: number;

/** A computer-side kit tool that always needs a person's yes. */
const wipe = defineKitTool({
  id: 'wipe.run',
  title: 'Wipe the scratch folder',
  description: 'Deletes the scratch folder on the computer.',
  tier: 'destructive',
  area: null,
  input: z.object({ name: z.string() }),
  output: z.object({ wiped: z.string() }),
  surfaces: { mcp: { toolName: 'wipe_run', servers: ['in-session'] } },
  run: async (_deps, input) => ({ wiped: input.name }),
});

/** The home's own runner, which a kit tool's call from a computer never reaches. */
const home: KitRunner = {
  runs: () => true,
  call: async () => {
    homeRuns += 1;
    return { ok: true, output: { wiped: 'on the home' } };
  },
};

/** The server as startup builds it, with the frame sender as the only fake. */
const server = () =>
  createWireToolsServer({
    db,
    registry: () => composeRegistry([kitDomain('wipe', [wipe], home)], { logger: noopLogger }),
    meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
    approvals,
    isKitTool: (name) => name === 'wipe_run',
    sendKitCall: async (_hostId, request) => {
      sent.push(request);
      return { ok: true, body: { ok: true, output: { wiped: 'scratch' } } };
    },
  });

/** Serve one `tools.call` for the kit tool from the computer, which agreed `kit.call`. */
const serveWipe = (signal: AbortSignal) => {
  const call: WireToolsCall = {
    op: 'tools.call',
    agentId: AGENT,
    sessionId: CHAT,
    runId,
    tool: 'wipe_run',
    input: { name: 'scratch' },
  };
  return server().serve(call, signal, {
    hostId,
    bootId: BOOT,
    callId: ulid(Date.now()),
    agreed: ['kit.call'],
    hold: () => true,
  });
};

/**
 * The gate's answer a `tools.call` carries, as the agent reads it: its status,
 * reason, capability and message. A tool's own output has none of these.
 */
function gateAnswerOf(outcome: unknown): Record<string, unknown> {
  expect(outcome).toMatchObject({ ok: true, output: expect.any(String) });
  const parsed = JSON.parse((outcome as { output: string }).output) as Record<string, unknown>;
  const { status, reason, capabilityId, message } = parsed;
  return Object.fromEntries(
    Object.entries({ status, reason, capabilityId, message }).filter(([, v]) => v !== undefined)
  );
}

/** The card the call waits on, once it is on the person's list, with no frame sent before it. */
async function card() {
  await vi.waitFor(() => {
    expect(sent).toEqual([]);
    expect(approvals.listPending()).toHaveLength(1);
  });
  return approvals.listPending()[0]!;
}

holdsEveryMark();
beforeEach(async () => {
  db = createTestDb();
  sent = [];
  homeRuns = 0;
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

describe('a kit tool call the home’s gate does not let through', () => {
  it('sends one kit.call once the person says yes, so the refusals below are the gate’s', async () => {
    const answer = serveWipe(new AbortController().signal);
    const waiting = await card();
    expect(sent).toEqual([]);
    approvals.grant(waiting.approvalId);
    expect(await answer).toMatchObject({ ok: true, output: expect.stringContaining('scratch') });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ op: 'kit.call', tool: 'wipe_run', input: { name: 'scratch' } });
    expect(homeRuns).toBe(0);
  });

  it('sends no kit.call when the person says no, and answers the tools.call with the refusal', async () => {
    const answer = serveWipe(new AbortController().signal);
    const waiting = await card();
    approvals.deny(waiting.approvalId, 'Not today.');
    // The gate's own refusal, as the tool's answer, and nothing the tool would have said.
    expect(gateAnswerOf(await answer)).toEqual({
      status: 'denied',
      reason: 'operator_denied',
      capabilityId: 'wipe.run',
      message: 'A person refused this: Not today.',
    });
    expect(sent).toEqual([]);
    expect(homeRuns).toBe(0);
  });

  it('sends no kit.call when the computer gives up a held call, and answers with the check-back refusal', async () => {
    const abort = new AbortController();
    const answer = serveWipe(abort.signal);
    await card();
    abort.abort();
    expect(gateAnswerOf(await answer)).toMatchObject({
      status: 'approval_required',
      capabilityId: 'wipe.run',
    });
    expect(approvals.listPending()).toEqual([]);
    expect(sent).toEqual([]);
    expect(homeRuns).toBe(0);
  });
});
