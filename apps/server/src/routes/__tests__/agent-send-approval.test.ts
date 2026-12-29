/**
 * An approved send or halt keeps its own caller (spec `send-to-an-agent` §6.2,
 * P52's one exception, DOR-5319). The real gate, the real approvals and real
 * keys through the real sign-in gate: the retry is named by the credential it
 * carries, the approval fits that caller alone, and everything the send
 * decides is decided again at the retry. No other capability's retry is named.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { agentSends, apikey, eq } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { LOWEST_LEVEL } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { readAuthDb } from '../../services/core/auth/index.js';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityHandlerContext,
} from '../../services/core/capabilities/index.js';
import { buildCaller } from '../../services/core/capabilities/context/caller.js';
import { initPermissionGate } from '../../services/core/capabilities/permission-enforcement.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { writeSendPolicy } from '../../services/mesh/send-policy/send-policy-store.js';
import { holdRun, releaseRun } from '../../services/session/turn-port/facts.js';
import {
  AGENT,
  OTHER_AGENT,
  ceilingOf,
  runRow,
  sendWorld,
  type SendWorld,
} from '../../services/runs/sends/__tests__/send-fixture.js';
import { runDoorCapabilities } from '../../services/runs/sends/run-doors.js';
import { agentSendDomain } from '../../services/runs/sends/send-capability.js';

const BUILD = { bearer: 'live-build-bot-key', keyId: 'key-build-bot', userId: 'owner-1' };
const DOCS = { bearer: 'live-docs-bot-key', keyId: 'key-docs-bot', userId: 'owner-1' };
const EDIT = { asks: 'when-risky', reach: 'edit' };
useProgramKeys([BUILD, DOCS]);

let home: string;
let world: SendWorld;
let approvals: ApprovalService;
let probed: CapabilityHandlerContext | undefined;
const site = swappableServer();

/**
 * Another capability that asks, and says nothing about its caller. It borrows a real id that a
 * key runs by its level.
 */
const probeDomain = {
  name: 'templates',
  capabilities: [
    defineCapability({
      id: 'templates.create',
      title: 'Probe',
      description: 'Records its caller.',
      tier: 'act',
      area: 'messages',
      approvalDisplayFields: [],
      input: z.object({}),
      output: z.object({}),
      surfaces: { http: { method: 'post', path: '/api/probe-act' } },
      invoke: async (_deps, _input, context) => {
        probed = context;
        return {};
      },
    }),
  ],
};

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-agent-send-approval-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Mount the doors over a world holding these keys. */
function serve(keys: Parameters<typeof sendWorld>[0]): void {
  world = sendWorld(keys);
  const deps = { directSendDeps: world.deps };
  site.mount(
    honoGroupListener([
      capabilityGroup(agentSendDomain, deps),
      capabilityGroup({ name: 'runs', capabilities: runDoorCapabilities }, deps),
      capabilityGroup(probeDomain),
    ])
  );
}

beforeEach(() => {
  probed = undefined;
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  // The owner asked to be asked before anything sends a message.
  initPermissionGate({
    readConfig: () => ({
      preset: 'trusted',
      defaults: { areas: { messages: 'ask' }, actions: {} },
    }),
    readAgentPermissions: async () => undefined,
  });
  serve([{ id: BUILD.keyId }, { id: DOCS.keyId }]);
});
afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
});

/** Post as a program, or as the owner with no key, with an approval when there is one. */
function post(url: string, body: object, who?: { bearer: string }, token?: string) {
  let call = request(site.server).post(url);
  if (who) call = call.set('Authorization', `Bearer ${who.bearer}`);
  if (token) call = call.set('X-DorkOS-Approval', token);
  return call.send(body);
}

const words = { to: AGENT, words: 'Draft the release notes.' };
const send = (who?: { bearer: string }, token?: string) => post('/api/messages', words, who, token);
const sends = () => world.db.select().from(agentSends).all();

/** Ask, and have the person say yes. */
async function approved(ask: Promise<{ status: number; body: Record<string, unknown> }>) {
  const { status, body } = await ask;
  expect([status, body.status]).toEqual([202, 'approval_required']);
  expect(approvals.grant(body.approvalId as string)).toBeUndefined();
  return body.approvalToken as string;
}

describe('an approved send', () => {
  it('runs for the program that asked, as that program', async () => {
    const token = await approved(send(BUILD));
    expect(sends()).toEqual([]);
    const res = await send(BUILD, token);
    expect(res.status).toBe(202);
    expect(res.body.caller).toMatchObject({ kind: 'program', name: `Bot ${BUILD.keyId}` });
    expect(sends()).toMatchObject([{ callerKey: `program:${BUILD.keyId}` }]);
  });

  it('runs for the owner, as the person', async () => {
    const res = await send(undefined, await approved(send()));
    expect(res.status).toBe(202);
    expect(sends()).toMatchObject([{ callerKind: 'person' }]);
  });

  it('fits no other caller, and stays unspent for its own', async () => {
    const token = await approved(send(BUILD));
    for (const other of [DOCS, undefined]) {
      const res = await send(other, token);
      expect([res.body.status, res.body.reason]).toEqual(['approval_required', 'wrong_action']);
    }
    expect(sends()).toEqual([]);
    expect((await send(BUILD, token)).body.caller).toMatchObject({ kind: 'program' });
    expect(sends()).toHaveLength(1);
  });

  it('is refused at the sign-in gate once its key is revoked', async () => {
    const token = await approved(send(BUILD));
    const auth = readAuthDb()!;
    auth.update(apikey).set({ enabled: false }).where(eq(apikey.id, BUILD.keyId)).run();
    try {
      expect((await send(BUILD, token)).status).toBe(401);
      expect(sends()).toEqual([]);
    } finally {
      auth.update(apikey).set({ enabled: true }).where(eq(apikey.id, BUILD.keyId)).run();
    }
  });

  it('runs at the level the program has at the retry, not at the ask', async () => {
    const row = { reach: 'own', levelJson: JSON.stringify(EDIT), wordsTrusted: true } as const;
    serve([{ id: BUILD.keyId, row }]);
    const token = await approved(send(BUILD));
    world.db.$client
      .prepare('UPDATE program_callers SET level_json = NULL, words_trusted = 0')
      .run();
    const res = await send(BUILD, token);
    expect(ceilingOf(world, res.body.runId)).toEqual({ ...LOWEST_LEVEL, byKey: true });
    expect(runRow(world.db, res.body.runId).marks).toEqual({ outsider: true });
  });

  it('carries the mark an agent’s turn took between the yes and the retry, and fits no other agent', async () => {
    writeSendPolicy(
      world.db,
      AGENT,
      { programs: { mode: 'all' }, agents: { mode: 'all' }, outsidePeers: false },
      'owner-1'
    );
    const registry = composeRegistry([agentSendDomain], {
      logger: noopLogger,
      directSendDeps: world.deps,
    });
    const sendAs = (agentId: string, approvalToken?: string) => {
      const identity = { agentPath: `/agents/${agentId}`, displayName: 'Fox', createdAt: '' };
      const headers = {
        'x-dorkos-agent': 't',
        ...(approvalToken ? { 'x-dorkos-approval': 'a' } : {}),
      };
      const callerPass = buildCaller(
        { headers, agentIdentity: identity } as never,
        { isPerson: () => false, ownerAccountId: () => null, agentIdAt: () => agentId },
        { approvalBindsCaller: true }
      )!;
      return registry.invoke('agent.send', words, {
        callerPass,
        identity,
        ...(approvalToken ? { approvalToken } : {}),
      });
    };
    const refusal = (call: Promise<unknown>) =>
      call.then(
        () => undefined,
        (err: { decision?: { payload: Record<string, string> } }) => err.decision?.payload
      );
    const asked = (await refusal(sendAs(OTHER_AGENT)))!;
    approvals.grant(asked.approvalId!);
    expect(await refusal(sendAs('01JZAGENTCCC0000000000000C', asked.approvalToken))).toMatchObject({
      reason: 'wrong_action',
    });
    world.agentHold = { marked: true };
    const answer = (await sendAs(OTHER_AGENT, asked.approvalToken)) as { runId: string };
    expect(runRow(world.db, answer.runId).marks).toEqual({ outsider: true });
  });

  it('names the program on its card, and raises none for a call nobody is named for', async () => {
    await send(BUILD);
    expect(approvals.listPending()[0]!.summary).toContain(`"Bot ${BUILD.keyId}" wants to run`);
    const nobody = await post('/api/messages', words, BUILD).set('X-DorkOS-Agent', 'not-live');
    expect([nobody.status, nobody.body.code]).toEqual([403, 'caller_unidentified']);
    expect(approvals.listPending()).toHaveLength(1);
  });

  it('leaves every other capability’s approved retry with no caller', async () => {
    serve([{ id: BUILD.keyId, row: { reach: 'own', levelJson: JSON.stringify(EDIT) } }]);
    const token = await approved(post('/api/probe-act', {}, BUILD));
    expect((await post('/api/probe-act', {}, BUILD, token)).status).toBe(200);
    expect(probed).toBeDefined();
    expect(probed!.caller).toBeUndefined();
  });
});

describe('an approved halt', () => {
  /** A run the build bot started, still queued. */
  async function queued(): Promise<string> {
    await send(BUILD, await approved(send(BUILD)));
    return sends()[0]!.runId;
  }
  const halt = (runId: string, who?: { bearer: string }, token?: string) =>
    post(`/api/runs/${runId}/halt`, {}, who, token);
  const status = (runId: string) => runRow(world.db, runId).status;

  it.each([
    ['the program that started it', BUILD],
    ['the owner', undefined],
  ])('stops a queued run for %s', async (_name, who) => {
    const runId = await queued();
    const res = await halt(runId, who, await approved(halt(runId, who)));
    expect(res.body).toMatchObject({ status: 'cancelled', stopped: true });
  });

  it('stops nothing for another caller, and stays unspent', async () => {
    const runId = await queued();
    const token = await approved(halt(runId, BUILD));
    expect((await halt(runId, DOCS, token)).body.reason).toBe('wrong_action');
    expect(status(runId)).toBe('queued');
    expect((await halt(runId, BUILD, token)).body.stopped).toBe(true);
  });

  it('asks a run that started between the yes and the retry to stop, naming who asked', async () => {
    const runId = await queued();
    const token = await approved(halt(runId, BUILD));
    const { store } = world.record;
    // Held, as a launch under way is, so it is not retired as dead.
    holdRun(runId);
    store.move(store.get(runId)!, 'starting', store.lease());
    const res = await halt(runId, BUILD, token);
    const asked = store.get(runId)!.endingDetail.stopRequests;
    releaseRun(runId);
    // Not stopped yet, only sure to be: its turn has not begun.
    expect(res.body).toMatchObject({
      stopped: false,
      note: expect.stringContaining('It will be stopped'),
    });
    expect(asked).toMatchObject([{ via: 'stop', by: `dork:program:${BUILD.keyId}` }]);
  });

  it('asks again, and stops nothing, once a key no longer reaches the run', async () => {
    serve([{ id: BUILD.keyId }, { id: DOCS.keyId, row: { reach: 'all' } }]);
    const runId = await queued();
    const token = await approved(halt(runId, DOCS));
    world.db.$client.prepare("UPDATE program_callers SET reach = 'own'").run();
    const res = await halt(runId, DOCS, token);
    expect([res.status, res.body.reason]).toEqual([202, 'wrong_action']);
    expect(status(runId)).toBe('queued');
  });
});
