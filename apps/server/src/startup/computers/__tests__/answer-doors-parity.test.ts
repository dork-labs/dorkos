/**
 * @vitest-environment node
 *
 * The two doors to a remote run's native ask, the chat and the Needs you card,
 * give the same result for the same ask (spec `space-computer-contract` §6,
 * "Answers"; Security's ruling on W16: gate on what an answer grants, not
 * where the run is), through the real answers, approvals and step-up routes:
 *
 * - a one-time yes from away goes through both with no passkey, and reaches
 *   the computer once;
 * - neither grants anything lasting: the chat sends Always allow as a one-time
 *   yes, and the card offers no Always allow;
 * - both write the same audit row: the person, the device, the computer, the
 *   run, the ask and the answer;
 * - the chat binds the ask to its run and computer: an ask of another run, or
 *   of another computer, is refused and nothing is sent.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createApprovalsRoutes } from '../../../routes/approvals.js';
import { createSessionAnswerRoutes } from '../../../routes/session-answers.js';
import { createStepUpRoutes } from '../../../routes/step-up.js';
import { setTestOwner } from '../../../routes/__tests__/test-owner.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { resetHeldStepUpsForTests } from '../../../services/core/auth/step-up/step-up-holds.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import type { ComputerReportRuns } from '../../../services/core/hub-relay/computer-status/computer-reports.js';
import { NativeCards } from '../../../services/core/hub-relay/native-cards/native-cards.js';
import { RemoteComputerFace } from '../../../services/core/hub-relay/remote-face/remote-face.js';
import { ackedRules } from '../../../services/core/hub-relay/remote-face/__tests__/face-deps.js';
import type { RulesChannel } from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { markIngress } from '../../../services/core/remote/ingress-mark.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  installRunRecord,
  uninstallRunRecord,
  getRunRecord,
} from '../../../services/runs/index.js';
import { RemoteLeases } from '../../../services/runs/remote-runs/remote-lease.js';
import {
  answerRemoteRun,
  installRemoteRunRouting,
} from '../../../services/runs/remote-runs/remote-run-face.js';
import { PendingAnswers } from '../../../services/runs/wire-receipts/pending-answers.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { NativeCardApprovals, describeNativeAskCapability } from '../native-card-approvals.js';
import { recordedControls } from '../remote-run-controls.js';

const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = '01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const OTHER_RUN = '01KJXYKJYW4N8QGQ5W4GB6YR99';
const ORIGIN = 'http://localhost:4242';
const target = swappableServer();

let tmpDir: string;
let db: Db;
let runId: string;
let cards: NativeCards;
let approvals: ApprovalService;
let bridge: NativeCardApprovals;
let frames: { op: string; response?: unknown }[];

/** The computer's status: it holds the run, and lists its asks. */
const status = (asks: ComputerReportRuns['asks']): ComputerReportRuns => ({
  bootId: BOOT,
  held: [{ runId, rulesVersion: 1 }],
  owed: [],
  owedMore: false,
  chats: [],
  facts: [],
  factsMore: false,
  asks,
  runtimes: [],
  outboxFull: false,
});

/** A native card for one ask, on one computer and run. */
function carded(askId: string, hostId = HOST, onRun = runId) {
  cards.offer({
    hostId,
    bootId: BOOT,
    askId,
    toolName: 'Bash',
    input: `{"command":"ls ${askId}"}`,
    runtime: 'claude-code',
    computerName: 'Build box',
  });
  cards.statusApplied(hostId, BOOT, { held: [{ runId: onRun }], asks: [{ runId: onRun, askId }] });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-answer-doors-'));
  initConfigManager(tmpDir);
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  resetHeldStepUpsForTests();
  setTestOwner('owner');
  const store = installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  const leases = new RemoteLeases(() => 0);
  const queued = store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  const starting = store.move(queued, 'starting', {
    ownerEpoch: remoteRunOwner(`dork:host:${HOST}`, BOOT),
    leaseUntil: null,
  });
  leases.lease(starting.id);
  runId = store.move(starting, 'started', { startedAt: store.stamp() }).id;
  cards = new NativeCards(
    () => 0,
    () => false
  );
  frames = [];
  const channel: RulesChannel = {
    computerId: 'computer-1',
    sendControl: async (_features, encode, parse) => {
      frames.push((JSON.parse(encode('c1')!) as { request: { op: string } }).request);
      return { ok: true, body: parse({ ok: true }) };
    },
  };
  const kept = new PendingAnswers(db);
  const face = new RemoteComputerFace({
    channel: () => channel,
    latest: () => status([{ runId, askId: 'toolu_1' }]),
    rules: ackedRules(),
    hostId: () => HOST,
    cards: () => cards,
    kept: () => kept,
  });
  installRemoteRunRouting({
    leases,
    controlsOf: (hostRef) =>
      hostRef === `dork:host:${HOST}` ? recordedControls(face, hostRef) : null,
  });
  approvals = new ApprovalService(db, {
    describeCapability: (id) => describeNativeAskCapability(id),
    computerNameOf: () => 'Build box',
  });
  bridge = new NativeCardApprovals({
    approvals: () => approvals,
    cards,
    answer: async (run, askId, response) =>
      !!(await answerRemoteRun(getRunRecord()!.store, run, askId, response)),
  });
  carded('toolu_1');
});

afterEach(() => {
  installRemoteRunRouting(null);
  uninstallRunRecord();
  setTestOwner(null);
  resetHeldStepUpsForTests();
  resetAuditTrail();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The chat's runtime here: the computer's forwarding runtime, which answers nothing itself. */
const forwarding = {
  type: `remote:${HOST}:claude-code`,
  hasSession: () => true,
  approveTool: () => {
    throw new Error('REMOTE_TURNS_USE_TURN_PORT');
  },
} as unknown as AgentRuntime;

/** Both doors, as a person away from this computer (over the tunnel) reaches them. */
function away() {
  return target.mount(
    honoGroupListener(
      [
        {
          path: '/api/sessions',
          routes: createSessionAnswerRoutes({ resolveRuntime: async () => forwarding }),
        },
        {
          path: '/api/approvals',
          routes: createApprovalsRoutes(approvals, {
            isLoginEnabled: () => true,
            activity: { emit: async () => {} } as never,
          }),
        },
        {
          path: '/api/step-up',
          routes: createStepUpRoutes({
            ownerId: () => 'owner',
            checkPassword: async () => 'wrong',
            minPasswordLength: async () => 8,
            setOwnerPassword: async () => undefined,
            trustedOrigins: () => [ORIGIN],
          }),
        },
      ],
      {
        before: async (c, next) => {
          markIngress(c.env.incoming, 'own-tunnel');
          c.set('user', {
            userId: 'owner',
            credential: 'cookie',
            sessionId: 'phone',
            route: 'tunnel',
          });
          await next();
        },
      }
    )
  );
}

/** Answer through the chat. */
const viaChat = (toolCallId: string, extra: Record<string, unknown> = {}) =>
  request(away())
    .post(`/api/sessions/${CHAT}/answers`)
    .set('Origin', ORIGIN)
    .send({ kind: 'approve', toolCallId, ...extra });

/** Answer through the Needs you card. */
async function viaCard(answer: 'once' | 'always') {
  bridge.reported(HOST);
  const id = approvals.listPending()[0]!.approvalId;
  return request(away()).post(`/api/approvals/${id}/decision`).set('Origin', ORIGIN).send({
    answer,
  });
}

/** One answer row, with its ask taken out of its source so two asks' rows compare. */
function withoutAsk(row: unknown) {
  const { source, ...rest } = row as Record<string, unknown> & { source: string };
  const { toolCallId, ...where } = JSON.parse(source) as { toolCallId?: string };
  return { ask: toolCallId, row: { ...rest, source: where } as Record<string, unknown> };
}

/** Let a decision's wait and the answer settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The answer rows the home wrote, without what differs by time or id. */
const answerRows = () =>
  db.$client
    .prepare(
      `select actor_id, actor_kind, credential, source, target_type, target_id, container_id, change, outcome
       from audit_events where action = 'hub.relay.turn.answer'`
    )
    .all();

describe('one ask, two doors (the lead’s parity test)', () => {
  it('a one-time yes from away goes through both with no passkey, and writes the same row', async () => {
    const chat = await viaChat('toolu_1');
    expect(chat.status).toBe(200);
    expect(frames.map((frame) => frame.op)).toEqual(['turn.answer']);

    // Another ask of the same run, through the card.
    carded('toolu_2');
    const card = await viaCard('once');
    await settled();
    expect(card.status).toBe(200);
    expect(frames.map((frame) => frame.op)).toEqual(['turn.answer', 'turn.answer']);

    const [chatRow, cardRow] = answerRows().map(withoutAsk);
    expect(chatRow?.ask).toBe('toolu_1');
    expect(cardRow?.ask).toBe('toolu_2');
    expect(cardRow?.row).toEqual(chatRow?.row);
    expect(chatRow?.row).toMatchObject({
      actor_id: 'owner',
      actor_kind: 'person',
      target_id: runId,
      container_id: `dork:host:${HOST}`,
    });
    expect(JSON.parse(chatRow?.row.change as string)).toEqual([
      { field: 'answer', after: 'allow' },
    ]);
    expect(chatRow?.row.credential).not.toBeNull();
  });

  it('neither door grants anything lasting for a remote ask', async () => {
    // The chat sends Always allow as a one-time yes: nothing standing crosses, so no passkey.
    const chat = await viaChat('toolu_1', { alwaysAllow: true });
    expect(chat.status).toBe(200);
    expect(frames).toEqual([
      expect.objectContaining({ response: { kind: 'tool', approved: true } }),
    ]);
    // The card offers no Always allow at all.
    carded('toolu_2');
    const card = await viaCard('always');
    expect(card.status).toBeGreaterThanOrEqual(400);
    await settled();
    expect(frames).toHaveLength(1);
  });
});

describe('the chat binds an ask to its run and computer', () => {
  it('refuses an ask of another run, or another computer, and sends nothing', async () => {
    carded('toolu_other_run', HOST, OTHER_RUN);
    carded('toolu_other_host', OTHER_HOST);
    for (const ask of ['toolu_other_run', 'toolu_other_host', 'toolu_never']) {
      const res = await viaChat(ask);
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect(frames).toEqual([]);
  });
});
