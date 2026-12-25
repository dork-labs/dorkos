/**
 * @vitest-environment node
 *
 * Another computer's native ask on Needs you, and its answer (spec
 * `space-computer-contract` §5.2 "Answers", §5.7; proofs G12 and G16; W16),
 * through the real approvals and step-up doors:
 *
 * - **G12:** the card is the existing approval card, named for its tool, with
 *   the computer on its "from" line, offering no Always allow; a yes reaches
 *   the computer once; a card that goes has its approval ended.
 * - **G16, gated on what an answer grants** (Security's ruling): a one-time
 *   answer from away needs no passkey and reaches the computer once; a
 *   standing yes is never granted, from away or at the desk.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { initConfigManager } from '../../../services/core/config-manager.js';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { currentAuditActor } from '../../../services/record/audit/audit-context.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { markIngress, type IngressKind } from '../../../services/core/remote/ingress-mark.js';
import { resetHeldStepUpsForTests } from '../../../services/core/auth/step-up/step-up-holds.js';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { createApprovalsRoutes } from '../../../routes/approvals.js';
import { createStepUpRoutes } from '../../../routes/step-up.js';
import type { ComputerReportRuns } from '../../../services/core/hub-relay/computer-status/computer-reports.js';
import { NativeCards } from '../../../services/core/hub-relay/native-cards/native-cards.js';
import { NativeAnswers } from '../../../services/core/hub-relay/remote-face/native-answer.js';
import type { RulesChannel } from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { PendingAnswers } from '../../../services/runs/wire-receipts/pending-answers.js';
import { NativeCardApprovals, describeNativeAskCapability } from '../native-card-approvals.js';

const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const ORIGIN = 'http://localhost:4242';
const PASSWORD = 'made-up confirmation password';
const target = swappableServer();

/** The computer's status: holding the run, with the ask pending when `asking`. */
const status = (asking = true): ComputerReportRuns => ({
  bootId: BOOT,
  held: [{ runId: RUN, rulesVersion: 1 }],
  owed: [],
  owedMore: false,
  chats: [],
  facts: [],
  factsMore: false,
  asks: asking ? [{ runId: RUN, askId: 'toolu_1' }] : [],
  runtimes: [],
  outboxFull: false,
});

let approvals: ApprovalService;
let cards: NativeCards;
let frames: { op: string }[];
let bridge: NativeCardApprovals;
/** Who the home's record of each answer names, as the answer path is reached. */
let answeredBy: (AuditActor | undefined)[];
let tmpDir: string;

beforeEach(() => {
  // A throwaway data folder: the doors read the real config.
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-native-card-approvals-'));
  initConfigManager(tmpDir);
  const db = createTestDb();
  // The audit trail names whoever's request it is, as on a running home.
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  resetHeldStepUpsForTests();
  approvals = new ApprovalService(db, {
    describeCapability: (id) => describeNativeAskCapability(id),
    computerNameOf: (hostRef) => (hostRef === `dork:host:${HOST}` ? 'Build box' : undefined),
  });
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
  // The computer's face's own answer path, over a channel that counts what it sends.
  const answers = new NativeAnswers({
    hostId: () => HOST,
    channel: () => channel,
    latest: () => status(),
    cards: () => cards,
    kept: () => new PendingAnswers(db),
  });
  answeredBy = [];
  bridge = new NativeCardApprovals({
    approvals: () => approvals,
    cards,
    answer: (runId, askId, response) => {
      answeredBy.push(currentAuditActor()?.actor);
      return answers.answer(runId, askId, response);
    },
  });
  cards.offer({
    hostId: HOST,
    bootId: BOOT,
    askId: 'toolu_1',
    toolName: 'Bash',
    input: '{"command":"rm -rf build"}',
    runtime: 'claude-code',
    computerName: 'Build box',
  });
  cards.statusApplied(HOST, BOOT, status());
});
afterEach(() => {
  resetAuditTrail();
  resetHeldStepUpsForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The approvals and step-up doors, as a person from `ingress` reaches them. */
function app(ingress?: IngressKind) {
  return target.mount(
    honoGroupListener(
      [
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
            checkPassword: async (password) => (password === PASSWORD ? 'ok' : 'wrong'),
            minPasswordLength: async () => 8,
            setOwnerPassword: async () => undefined,
            trustedOrigins: () => [ORIGIN],
          }),
        },
      ],
      {
        before: async (c, next) => {
          if (ingress) markIngress(c.env.incoming, ingress);
          c.set('user', {
            userId: 'owner',
            credential: 'cookie',
            sessionId: 'browser-a',
            route: ingress === 'own-tunnel' ? 'tunnel' : 'local',
          });
          await next();
        },
      }
    )
  );
}

/** Let the decision's wait and the answer settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('a native ask on Needs you (G12)', () => {
  it('is the existing approval card, from that computer, with no Always allow', () => {
    bridge.reported(HOST);
    bridge.reported(HOST);
    const pending = approvals.listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      capabilityId: 'computers.native_ask',
      capabilityTitle: 'Build box · Claude Code wants to run Bash',
      tier: 'destructive',
      requestedVia: 'Build box',
    });
    expect(pending[0]?.alwaysOffered ?? false).toBe(false);
  });

  it('reaches the computer once when answered at this computer', async () => {
    bridge.reported(HOST);
    const id = approvals.listPending()[0]!.approvalId;
    const res = await request(app())
      .post(`/api/approvals/${id}/decision`)
      .set('Origin', ORIGIN)
      .send({ answer: 'once' });
    expect(res.status).toBe(200);
    await settled();
    expect(frames).toEqual([expect.objectContaining({ op: 'turn.answer', runId: RUN })]);
    expect(frames[0]).toMatchObject({ response: { kind: 'tool', approved: true } });
  });

  it('ends the approval of a card that goes, so no later yes reaches anything', async () => {
    bridge.reported(HOST);
    const id = approvals.listPending()[0]!.approvalId;
    cards.statusApplied(HOST, BOOT, status(false));
    bridge.reported(HOST);
    expect(approvals.listPending()).toEqual([]);
    await request(app()).post(`/api/approvals/${id}/decision`).set('Origin', ORIGIN).send({
      answer: 'once',
    });
    await settled();
    expect(frames).toEqual([]);
  });
});

describe('an answer from away (G16, gated on what it grants)', () => {
  it('a one-time answer needs no passkey from away, and reaches the computer once', async () => {
    bridge.reported(HOST);
    const id = approvals.listPending()[0]!.approvalId;
    const res = await request(app('own-tunnel'))
      .post(`/api/approvals/${id}/decision`)
      .set('Origin', ORIGIN)
      .send({ answer: 'once' });
    expect(res.status).toBe(200);
    await settled();
    expect(frames.map((frame) => frame.op)).toEqual(['turn.answer']);
    // A second answer reaches nothing more.
    await request(app()).post(`/api/approvals/${id}/decision`).set('Origin', ORIGIN).send({
      answer: 'once',
    });
    await settled();
    expect(frames).toHaveLength(1);
  });

  it('a standing yes is never granted: the card offers no Always allow, from away or at the desk', async () => {
    bridge.reported(HOST);
    const id = approvals.listPending()[0]!.approvalId;
    for (const where of ['own-tunnel', undefined] as const) {
      const res = await request(app(where))
        .post(`/api/approvals/${id}/decision`)
        .set('Origin', ORIGIN)
        .send({ answer: 'always' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    await settled();
    expect(frames).toEqual([]);
    expect(approvals.answerScope(id)?.state).toBe('pending');
  });
});

describe('who answered (Security, on W16)', () => {
  /** The person whose request decided, as the doors' own audit scope names them. */
  async function decidedBy(answer: 'once' | 'deny'): Promise<AuditActor | undefined> {
    bridge.reported(HOST);
    const id = approvals.listPending()[0]!.approvalId;
    const res = await request(app())
      .post(`/api/approvals/${id}/decision`)
      .set('Origin', ORIGIN)
      .send({ answer });
    expect(res.status).toBe(200);
    await settled();
    return answeredBy[0];
  }

  it.each(['once', 'deny'] as const)(
    'stamps the person who decided on a %s, never the install account',
    async (answer) => {
      const actor = await decidedBy(answer);
      expect(frames).toEqual([
        expect.objectContaining({
          response: expect.objectContaining({ approved: answer === 'once' }),
        }),
      ]);
      expect(actor).toMatchObject({ kind: 'person', accountId: 'owner' });
    }
  );
});
