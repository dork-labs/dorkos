/**
 * Every DorkOS account write is for the owner of this DorkOS and
 * nobody else (DOR-2652); every read stays open.
 *
 * Driven route by route over the real cloud router, with the services each
 * write would reach replaced by spies. A refused caller must get the plain
 * sentence AND leave its write's spy untouched; an allowed one must reach it.
 * The table is the whole surface, so a write added to `routes/cloud.ts` or
 * `routes/cloud-communities.ts` without the bar has to be added here to be
 * covered, and the reads below pin that the bar did not spread to them.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, type Mock } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { StagedArchive } from '../../services/core/cloud/community-move-upload.js';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';

// The session gate lets every request through: these cases are about the
// routes' own bars, and each one sets the user the gate would have proved
// (`before` below), as the Express version stubbed `res.locals.user`.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));

const manager = vi.hoisted(() => ({
  startLink: vi.fn(async () => ({})),
  getStatus: vi.fn(() => ({ state: 'idle' })),
  unlink: vi.fn(async () => undefined),
  cancelLink: vi.fn(async () => ({ state: 'idle' })),
  getSummary: vi.fn(() => ({ linked: true, accountLabel: null, lastHeartbeatAt: null })),
  checkLink: vi.fn(async () => ({ linked: true, accountLabel: null, lastHeartbeatAt: null })),
}));
vi.mock('../../services/core/auth/cloud-link.js', () => ({
  getCloudLinkManager: () => manager,
  getCloudLinkGeneration: () => 0,
}));

const plan = vi.hoisted(() => ({
  readPlanOverview: vi.fn(async () => null),
  readUsage: vi.fn(async () => null),
  readNudge: vi.fn(async () => null),
  listMembers: vi.fn(async () => null),
  listOrgs: vi.fn(async () => null),
  listSeats: vi.fn(async () => null),
  assignSeat: vi.fn(async () => ({})),
  releaseSeat: vi.fn(async () => undefined),
}));
vi.mock('../../services/core/cloud/plan.js', () => plan);

vi.mock('../../services/core/cloud/v1-client.js', () => ({
  isCloudLinked: () => true,
  problemOf: () => null,
  isAbsent: () => false,
}));

const billing = vi.hoisted(() => ({
  readOffers: vi.fn(async () => null),
  openBillingPage: vi.fn(async () => 'https://account.example.invalid/page'),
  requestAccountExport: vi.fn(async () => ({
    requestedAt: '2026-10-01T00:00:00Z',
    readyAt: null,
    downloadUrl: null,
  })),
  requestAccountDeletion: vi.fn(async () => ({
    requestedAt: '2026-10-01T00:00:00Z',
    confirmationSentTo: 'p***@example.invalid',
    confirmBy: null,
  })),
}));
vi.mock('../../services/core/cloud/billing-pages.js', () => billing);

vi.mock('../../services/core/cloud/credits-availability.js', () => ({
  creditsKilled: () => false,
}));
vi.mock('../../services/core/cloud/credits-runtimes.js', () => ({
  creditsStatus: async () => ({}),
  creditsRuntimeViews: () => [{ type: 'claude-code', wired: true }],
}));
const credits = vi.hoisted(() => ({
  // The default route asks whether a change changes anything before it asks
  // whether a whole-runtime switch would cut a reply off.
  creditsIsDefaultFor: vi.fn(() => false),
  setCreditsDefault: vi.fn(),
  undoFilledDefaults: vi.fn(() => []),
  dismissCreditsNotice: vi.fn(),
}));
vi.mock('../../services/core/cloud/credits-defaults.js', () => credits);

const hosted = vi.hoisted(() => ({
  startCommunity: vi.fn(async () => ({ community: {}, claimReady: false })),
  takeClaimLink: vi.fn(async () => ({ claimUrl: 'https://x.example.invalid', expiresAt: '' })),
  keepCommunity: vi.fn(async () => ({ community: {}, heldCommunityIds: [] })),
  restoreCommunity: vi.fn(async () => ({})),
  startMove: vi.fn(),
  cancelMove: vi.fn(async () => ({})),
  readMove: vi.fn(async () => null),
  readHostedCommunities: vi.fn(async () => null),
  checkCommunityName: vi.fn(async () => null),
  readAccountSignInOrigins: vi.fn(async () => null),
}));
vi.mock('../../services/core/cloud/hosted-communities.js', () => hosted);

const moveUploads = vi.hoisted(() => ({
  // Refused as an empty file, the way staging refuses one: reaching it is all
  // these tests need to see.
  stageArchive: vi.fn(async (): Promise<StagedArchive> => {
    const { StagingError } = await import('../../services/core/cloud/community-move-upload.js');
    throw new StagingError('empty');
  }),
  uploads: {
    retry: vi.fn(() => false),
    discard: vi.fn(),
    progress: vi.fn(() => null),
    begin: vi.fn(),
  },
}));
vi.mock('../../services/core/cloud/community-move-upload.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/cloud/community-move-upload.js')>()),
  stageArchive: moveUploads.stageArchive,
  communityMoveUploads: moveUploads.uploads,
}));

/** Whether login is on, read by the person bar exactly as `sessionGate` reads it. */
const posture = vi.hoisted(() => ({ authEnabled: false }));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    // Spaces on (DOR-2740): the hosted-community routes exist only then.
    get: (key: string) =>
      key === 'auth'
        ? { enabled: posture.authEnabled }
        : key === 'spaces'
          ? { enabled: true }
          : undefined,
    onChange: () => () => {},
  },
}));

/** The account that owns this install. */
const OWNER_ID = 'user_owner';
/** What `readOwnerAccount` answers; `null` when no owner account can be read. */
const owner = vi.hoisted(() => ({
  account: { id: 'user_owner', name: 'Owner' } as { id: string; name: string } | null,
}));
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => owner.account,
}));

import { cloudGroups, HELD_ACCOUNT_WRITES as HELD } from './cloud-account-doors.js';
// After the route: the chain imports the auth module, which must load after
// the mocks above have replaced who owns this install.
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { createStepUpRoutes } from '../step-up.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  resetHeldStepUpsForTests,
  holdStepUp,
  MAX_HELD_STEP_UPS_PER_SESSION,
} from '../../services/core/auth/step-up/step-up-holds.js';
import {
  initMoveStaging,
  moveStagingRoot,
} from '../../services/core/cloud/community-move-upload.js';

/** A data directory whose staging folder holds this file's made-up exports. */
const MOVE_HOME = mkdtempSync(path.join(tmpdir(), 'owner-bar-moves-'));
beforeAll(() => initMoveStaging(MOVE_HOME));

/** A staged-export folder where staging makes them, so discarding may remove it. */
function stagingDir(): string {
  return mkdtempSync(path.join(moveStagingRoot(MOVE_HOME), 'move-'));
}

/** Who `sessionGate` resolved, as a test sets it; nobody by default (login off). */
let signedInUser: import('../../services/core/auth/session-gate.js').RequestUser | undefined;

const server = listeningServer(
  honoGroupListener(cloudGroups(), {
    before: async (c, next) => {
      if (signedInUser) c.set('user', signedInUser);
      await next();
    },
  })
);

/** One account write: how to call it, and the spy it reaches when allowed. */
interface Write {
  name: string;
  method: 'post' | 'put' | 'delete';
  path: string;
  body?: object;
  effect: Mock;
  /** Completes "Only the owner of this DorkOS can …". */
  action: string;
}

const WRITES: Write[] = [
  {
    name: 'start a link',
    method: 'post',
    path: '/link-flows',
    effect: manager.startLink,
    action: 'link this computer to a DorkOS account',
  },
  {
    name: 'cancel a link',
    method: 'delete',
    path: '/link-flows/current',
    effect: manager.cancelLink,
    action: 'stop linking this computer to a DorkOS account',
  },
  {
    name: 'unlink',
    method: 'delete',
    path: '/account-link',
    effect: manager.unlink,
    action: 'unlink this computer from its DorkOS account',
  },
  {
    name: 'check the link',
    method: 'post',
    path: '/account-link/checks',
    effect: manager.checkLink,
    action: 'check this computer’s DorkOS account link',
  },
  {
    name: 'assign a seat',
    method: 'post',
    path: '/seats/seat_1/assign',
    body: { subject: { kind: 'user', id: 'acct_1' } },
    effect: plan.assignSeat,
    action: 'change who holds a seat',
  },
  {
    name: 'release a seat',
    method: 'post',
    path: '/seats/seat_1/release',
    effect: plan.releaseSeat,
    action: 'change who holds a seat',
  },
  ...(['portal', 'topup', 'checkout'] as const).map((page): Write => ({
    name: `open the ${page} page`,
    method: 'post',
    path: `/billing/${page}`,
    body: page === 'checkout' ? { skuId: 'sku_1' } : {},
    effect: billing.openBillingPage,
    action: 'open billing for the DorkOS account',
  })),
  {
    name: 'request an export',
    method: 'post',
    path: '/account/exports',
    effect: billing.requestAccountExport,
    action: 'export the DorkOS account’s data',
  },
  {
    name: 'request deletion',
    method: 'post',
    path: '/account/deletion',
    effect: billing.requestAccountDeletion,
    action: 'delete the DorkOS account',
  },
  {
    name: 'choose a credits default',
    method: 'put',
    path: '/credits/default',
    body: { runtime: 'claude-code', useCredits: false },
    effect: credits.setCreditsDefault,
    action: 'choose what runs on DorkOS credits',
  },
  {
    name: 'undo the credits DorkOS filled',
    method: 'post',
    path: '/credits/undo-filled',
    effect: credits.undoFilledDefaults,
    action: 'choose what runs on DorkOS credits',
  },
  {
    name: 'dismiss a credits notice',
    method: 'post',
    path: '/credits/notices/dismiss',
    body: { kind: 'offer' },
    effect: credits.dismissCreditsNotice,
    action: 'dismiss a note about DorkOS credits',
  },
  {
    name: 'start a space',
    method: 'post',
    path: '/communities',
    body: { idempotencyKey: 'k1', name: 'Team' },
    effect: hosted.startCommunity,
    action: 'start a space on the DorkOS account',
  },
  {
    name: 'start a move',
    method: 'post',
    path: '/communities/moves?idempotencyKey=k1&name=Team',
    effect: moveUploads.stageArchive,
    action: 'move a space to the DorkOS account',
  },
  {
    name: 'cancel a move',
    method: 'post',
    path: '/communities/moves/move_1/cancel',
    effect: hosted.cancelMove,
    action: 'move a space to the DorkOS account',
  },
  {
    name: 'resend a move',
    method: 'put',
    path: '/communities/moves/move_1/file',
    effect: moveUploads.uploads.retry,
    action: 'move a space to the DorkOS account',
  },
  {
    name: 'take a claim link',
    method: 'post',
    path: '/communities/c_1/claim-link',
    effect: hosted.takeClaimLink,
    action: 'open the link that makes someone a space’s owner',
  },
  {
    name: 'keep a space',
    method: 'post',
    path: '/communities/c_1/keep',
    body: { expectedHeldCommunityIds: [] },
    effect: hosted.keepCommunity,
    action: 'choose which spaces stay open',
  },
  {
    name: 'reopen a space',
    method: 'post',
    path: '/communities/c_1/restorations',
    effect: hosted.restoreCommunity,
    action: 'choose which spaces stay open',
  },
];

/** Send one write, with whatever headers a posture adds. */
function send(write: Write, headers: Record<string, string> = {}) {
  const req = request(server)[write.method](`/api/cloud${write.path}`);
  for (const [key, value] of Object.entries(headers)) req.set(key, value);
  return write.body === undefined ? req : req.send(write.body);
}

/** The sentence and code a refused caller got: every account write answers a problem document. */
function refusalOf(body: { code?: unknown; detail?: unknown; type?: unknown }) {
  expect(body.type).toBe(`urn:dorkos:problem:${String(body.code)}`);
  return { code: body.code, sentence: body.detail };
}

describe('the DorkOS account owner bar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHeldStepUpsForTests();
    posture.authEnabled = false;
    signedInUser = undefined;
  });

  describe.each(WRITES)('$name', (write) => {
    it('refuses an agent with a plain sentence, and does nothing', async () => {
      const res = await send(write, { 'x-dorkos-agent': 'agent-token-abc' }).expect(403);
      const { code, sentence } = refusalOf(res.body);
      expect(code).toBe('person_only');
      expect(sentence).toMatch(/^Only you can .+\.$/);
      expect(write.effect).not.toHaveBeenCalled();
    });

    it('refuses a caller holding an approval token', async () => {
      await send(write, { 'x-dorkos-approval': 'approval-token-abc' }).expect(403);
      expect(write.effect).not.toHaveBeenCalled();
    });

    // A program key is refused with login off too, on the hand routes and the mount alike.
    it.each([true, false])('with login %s, refuses the owner’s API key alone', async (on) => {
      posture.authEnabled = on;
      signedInUser = { userId: OWNER_ID, credential: 'api-key', credentialId: 'key-1' };
      const res = await send(write).expect(403);
      expect(refusalOf(res.body).code).toBe('person_only');
      expect(write.effect).not.toHaveBeenCalled();
    });

    it('with login on, refuses a signed-in person who does not own this install', async () => {
      posture.authEnabled = true;
      signedInUser = { userId: 'user_member', credential: 'cookie' };
      const res = await send(write).expect(403);
      expect(refusalOf(res.body)).toEqual({
        code: 'owner_only',
        sentence: `Only the owner of this DorkOS can ${write.action}.`,
      });
      expect(write.effect).not.toHaveBeenCalled();
    });

    it('with login on, lets the owner signed in to the app through', async () => {
      posture.authEnabled = true;
      signedInUser = { userId: OWNER_ID, credential: 'cookie', sessionId: 'owner-browser' };
      const res = await send(write);
      if (HELD.has(write.name)) {
        expect(res.status).toBe(428);
        expect(write.effect).not.toHaveBeenCalled();
      } else {
        expect(res.status).not.toBe(403);
        expect(write.effect).toHaveBeenCalled();
      }
    });

    it('with login on, refuses everyone when no owner account can be read', async () => {
      posture.authEnabled = true;
      signedInUser = { userId: OWNER_ID, credential: 'cookie', sessionId: 'owner-browser' };
      owner.account = null;
      try {
        const res = await send(write).expect(403);
        expect(refusalOf(res.body).code).toBe('owner_only');
        expect(write.effect).not.toHaveBeenCalled();
      } finally {
        owner.account = { id: OWNER_ID, name: 'Owner' };
      }
    });

    it('with login off, lets the person at this computer through', async () => {
      owner.account = null;
      try {
        const res = await send(write);
        expect(res.status).not.toBe(403);
        expect(write.effect).toHaveBeenCalled();
      } finally {
        owner.account = { id: OWNER_ID, name: 'Owner' };
      }
    });
  });

  describe('reads a member or an agent may still make', () => {
    it.each([
      // The account's plain reads are capabilities now: `cloud-read-capabilities.test.ts`.
      '/account-link',
      '/orgs',
      '/orgs/org_1/seats',
      '/orgs/org_1/members',
      '/credits',
      '/communities',
      '/communities/sign-in',
      '/communities/moves/move_1',
    ])('GET %s answers an agent', async (path) => {
      const res = await request(server)
        .get(`/api/cloud${path}`)
        .set('x-dorkos-agent', 'agent-token-abc');
      expect(res.status).toBe(200);
    });

    it('answers a signed-in person who does not own this install', async () => {
      posture.authEnabled = true;
      signedInUser = { userId: 'user_member', credential: 'cookie' };
      await request(server).get('/api/cloud/orgs').expect(200);
      await request(server).get('/api/cloud/credits').expect(200);
      await request(server).get('/api/cloud/account-link').expect(200);
    });
    describe('the code waiting for approval', () => {
      const waiting = {
        state: 'pending',
        pending: {
          userCode: 'WXYZ7890',
          verificationUri: 'https://x/activate',
          expiresAt: 'later',
        },
      };

      it('is shown to the person at this computer, so every tab shows the one code', async () => {
        manager.getStatus.mockReturnValueOnce(waiting);
        const res = await request(server).get('/api/cloud/account-link').expect(200);
        expect(res.body.pending.userCode).toBe('WXYZ7890');
      });

      it('is never shown to an agent, which could approve it with an account of its own', async () => {
        manager.getStatus.mockReturnValueOnce(waiting);
        const res = await request(server)
          .get('/api/cloud/account-link')
          .set('x-dorkos-agent', 'agent-token-abc')
          .expect(200);
        expect(res.body).toEqual({ state: 'pending' });
      });

      it('is never shown to a signed-in person who does not own this install', async () => {
        posture.authEnabled = true;
        signedInUser = { userId: 'user_member', credential: 'cookie' };
        manager.getStatus.mockReturnValueOnce(waiting);
        const res = await request(server).get('/api/cloud/account-link').expect(200);
        expect(res.body.pending).toBeUndefined();
      });
    });
  });
});

describe('DorkOS account confirmation', () => {
  let via: 'direct' | 'own-tunnel' | 'managed' | 'wifi' = 'direct';
  let browser = 'owner-browser';
  let confirmer = OWNER_ID;
  const origin = 'http://localhost:4242';
  const confirmedServer = listeningServer(
    honoGroupListener(
      [
        ...cloudGroups(),
        {
          path: '/api/step-up',
          routes: createStepUpRoutes({
            ownerId: () => OWNER_ID,
            checkPassword: async (password) => (password === 'made-up-password' ? 'ok' : 'wrong'),
            minPasswordLength: async () => 8,
            setOwnerPassword: async () => undefined,
            trustedOrigins: () => [origin],
          }),
        },
      ],
      {
        before: async (c, next) => {
          c.set('user', { userId: confirmer, credential: 'cookie', sessionId: browser });
          if (via !== 'direct') markIngress(c.env.incoming, via);
          await next();
        },
      }
    )
  );

  beforeEach(() => {
    vi.clearAllMocks();
    resetHeldStepUpsForTests();
    posture.authEnabled = false;
    browser = 'owner-browser';
    via = 'direct';
    confirmer = OWNER_ID;
    owner.account = { id: OWNER_ID, name: 'Owner' };
  });
  const heldWrites: Write[] = [
    ...WRITES.filter((write) => HELD.has(write.name)),
    {
      name: 'choose DorkOS credits',
      method: 'put',
      path: '/credits/default',
      body: { runtime: 'claude-code', useCredits: true },
      effect: credits.setCreditsDefault,
      action: 'choose what runs on DorkOS credits',
    },
  ];
  function sendConfirmed(write: Write) {
    const req = request(confirmedServer)
      [write.method](`/api/cloud${write.path}`)
      .set('Origin', origin);
    return write.body === undefined ? req : req.send(write.body);
  }
  function confirm(id: string) {
    return request(confirmedServer)
      .post(`/api/step-up/${id}/password`)
      .set('Origin', origin)
      .send({ password: 'made-up-password' });
  }
  describe.each(heldWrites)('$name', (write) => {
    it.each(['direct', 'own-tunnel', 'managed'] as const)(
      'holds the write from %s',
      async (route) => {
        via = route;
        const held = await sendConfirmed(write);
        expect(held.status).toBe(428);
        expect(write.effect).not.toHaveBeenCalled();
        browser = 'other-browser';
        expect((await confirm(held.body.heldActionId)).body.code).toBe('held_by_another_browser');
        expect(write.effect).not.toHaveBeenCalled();
        browser = 'owner-browser';
        expect((await confirm(held.body.heldActionId)).body).toMatchObject({
          ok: true,
          status: 200,
        });
        expect(write.effect).toHaveBeenCalledOnce();
      }
    );
    it('keeps the Wi-Fi refusal', async () => {
      via = 'wifi';
      // The mount refuses the network before the hold; a hand route's front-door half refused it there.
      const code = HELD.get(write.name) ? 'not_from_wifi' : 'operator_only';
      expect((await sendConfirmed(write)).body).toMatchObject({ status: 403, code });
      expect(write.effect).not.toHaveBeenCalled();
    });
    it.runIf(HELD.get(write.name))(
      'holds its hand route’s statement, confirmed only by the owner',
      async () => {
        posture.authEnabled = true;
        const held = await sendConfirmed(write);
        expect([held.status, held.headers['cache-control'], Object.keys(held.body).sort()]).toEqual(
          [428, 'no-store', ['code', 'error', 'expiresAt', 'heldActionId', 'requestCode']]
        );
        const view = await request(confirmedServer).get(`/api/step-up/${held.body.heldActionId}`);
        expect([view.body.kind, view.body.reason]).toEqual(HELD.get(write.name));
        // Another signed-in account in the asking browser: `runAccountWrite`'s front-door bar runs again.
        confirmer = 'user_member';
        const refused = (await confirm(held.body.heldActionId)).body;
        expect([refused.status, refused.result?.code]).toEqual([403, 'operator_only']);
        expect(write.effect).not.toHaveBeenCalled();
      }
    );
  });
  it('runs a held seat change with exactly the input it was asked with', async () => {
    const seat = WRITES.find((write) => write.name === 'assign a seat')!;
    const first = await sendConfirmed(seat);
    expect(
      (await sendConfirmed({ ...seat, body: { subject: { kind: 'agent', id: 'a1' } } })).status
    ).toBe(428);
    expect((await confirm(first.body.heldActionId)).body.status).toBe(200);
    expect(plan.assignSeat.mock.calls).toEqual([['seat_1', { kind: 'user', id: 'acct_1' }]]);
  });
  it.each(['direct', 'own-tunnel', 'managed'] as const)(
    'holds a staged move from %s before any outgoing upload',
    async (route) => {
      via = route;
      const directory = stagingDir();
      const filePath = path.join(directory, 'export.zip');
      writeFileSync(filePath, 'made-up-export');
      moveUploads.stageArchive.mockResolvedValueOnce({
        filePath,
        bytes: 14,
        sha256: 'a'.repeat(64),
      });
      hosted.startMove.mockResolvedValueOnce({
        move: { moveId: 'northwind-move', state: 'ready' },
        upload: null,
      });
      try {
        const held = await request(confirmedServer)
          .post('/api/cloud/communities/moves?idempotencyKey=held&name=Northwind')
          .set('Origin', origin)
          .set('Content-Type', 'application/zip')
          .send(Buffer.from('made-up-export'));
        expect(held.status).toBe(428);
        expect(hosted.startMove).not.toHaveBeenCalled();
        expect(moveUploads.uploads.begin).not.toHaveBeenCalled();
        browser = 'other-browser';
        expect((await confirm(held.body.heldActionId)).body.code).toBe('held_by_another_browser');
        expect(hosted.startMove).not.toHaveBeenCalled();
        browser = 'owner-browser';
        expect((await confirm(held.body.heldActionId)).body).toMatchObject({
          ok: true,
          status: 200,
        });
        expect(hosted.startMove).toHaveBeenCalledOnce();
        expect(moveUploads.uploads.begin).not.toHaveBeenCalled();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
  // The account's refusal answers 200, so the hold's own failure cleanup never sees it.
  it('removes the staged export when the account refuses a confirmed move', async () => {
    via = 'own-tunnel';
    const directory = stagingDir();
    const filePath = path.join(directory, 'export.zip');
    writeFileSync(filePath, 'made-up-export');
    moveUploads.stageArchive.mockResolvedValueOnce({
      filePath,
      bytes: 14,
      sha256: 'c'.repeat(64),
    });
    hosted.startMove.mockRejectedValueOnce(new Error('made-up outage'));
    try {
      const held = await request(confirmedServer)
        .post('/api/cloud/communities/moves?idempotencyKey=refused&name=Northwind')
        .set('Origin', origin)
        .set('Content-Type', 'application/zip')
        .send(Buffer.from('made-up-export'));
      expect(held.status).toBe(428);
      expect(existsSync(filePath)).toBe(true);
      const confirmed = await confirm(held.body.heldActionId);
      expect(confirmed.body).toMatchObject({ ok: true, status: 200, result: { ok: false } });
      expect(existsSync(filePath)).toBe(false);
      expect(moveUploads.uploads.begin).not.toHaveBeenCalled();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it.each(['cancelled', 'capacity refused'] as const)(
    'removes a %s staged export and caps pending moves per browser',
    async (ending) => {
      via = 'own-tunnel';
      const directory = stagingDir();
      const filePath = path.join(directory, 'export.zip');
      writeFileSync(filePath, 'made-up-export');
      moveUploads.stageArchive.mockResolvedValueOnce({
        filePath,
        bytes: 14,
        sha256: 'b'.repeat(64),
      });
      const send = () =>
        request(confirmedServer)
          .post('/api/cloud/communities/moves?idempotencyKey=bounded&name=Northwind')
          .set('Origin', origin)
          .set('Content-Type', 'application/zip')
          .send(Buffer.from('made-up-export'));
      try {
        const held = await send();
        expect(held.status).toBe(428);
        expect(existsSync(filePath)).toBe(true);
        const pending = await send();
        expect(pending.status).toBe(409);
        expect(pending.body.code).toBe('move_pending');
        expect(moveUploads.stageArchive).toHaveBeenCalledOnce();
        if (ending === 'capacity refused') {
          for (let i = 1; i < MAX_HELD_STEP_UPS_PER_SESSION; i++)
            holdStepUp(
              {
                kind: 'cloud.space',
                target: 'another-move',
                input: { i },
                reason: 'Move another space.',
                commit: async () => ({ status: 200, body: {} }),
              },
              'owner-browser'
            );
          expect(() =>
            holdStepUp(
              {
                kind: 'cloud.space',
                target: 'overflow',
                input: {},
                reason: 'Move another space.',
                commit: async () => ({ status: 200, body: {} }),
              },
              'owner-browser'
            )
          ).toThrow('Too many actions are waiting.');
          expect(existsSync(filePath)).toBe(true);
          expect((await send()).status).toBe(409);
          expect(moveUploads.stageArchive).toHaveBeenCalledOnce();
        }
        expect(
          (
            await request(confirmedServer)
              .delete(`/api/step-up/${held.body.heldActionId}`)
              .set('Origin', origin)
          ).status
        ).toBe(204);
        await vi.waitFor(() => expect(existsSync(filePath)).toBe(false));
        expect(hosted.startMove).not.toHaveBeenCalled();
        expect(moveUploads.uploads.begin).not.toHaveBeenCalled();
        // Its reservation is gone too: the next request reaches ordinary staging validation.
        expect((await send()).status).toBe(400);
        expect(moveUploads.stageArchive).toHaveBeenCalledTimes(2);
      } finally {
        resetHeldStepUpsForTests();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});
