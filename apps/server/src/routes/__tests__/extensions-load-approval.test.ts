/**
 * Who may record the approval that lets an extension run code inside DorkOS
 * (DOR-516) — the question "can an agent approve its own extension?", answered by
 * reproduction rather than by reading the code.
 *
 * Three write paths reach `extensions.approvedToRun`, and every one is exercised
 * here against an adversary, because a gate that covers two of three is a gate an
 * agent routes around:
 *
 * 1. `PUT /api/extensions/:id/run-approval` — the app's own button (this file).
 * 2. `PATCH /api/config` — the general operator-only config write. Its bars are
 *    pinned in `config.test.ts`; what THIS file adds is that the new field is
 *    actually in the guarded set, which is a different claim from "the guard
 *    works".
 * 3. `operator.config_patch` — the capability tool, which refuses operator-only
 *    paths unconditionally with no posture to argue about.
 *
 * ## The residual, reproduced rather than described
 *
 * With login OFF — the shipped default — a caller that simply omits its
 * `X-DorkOS-Agent` header IS the local operator as far as DorkOS can tell, and it
 * can approve an extension. That is DOR-505's documented residual, it reaches this
 * field exactly as it reaches `auth.enabled`, and there is a test below that says
 * so out loud rather than leaving a reader to assume the gate is tighter than it
 * is. Do not describe this route as "only a person can" without the qualifier.
 *
 * @module routes/__tests__/extensions-load-approval
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';

/** Mutable posture + stored config the mocked config manager reports. */
const state = vi.hoisted(() => ({
  authEnabled: false,
  extensions: { enabled: ['my-ext'], disabled: [] as string[], approvedToRun: [] as string[] },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'auth' ? { enabled: state.authEnabled } : state.extensions),
    set: (key: string, value: unknown) => {
      if (key === 'extensions') state.extensions = value as typeof state.extensions;
    },
  },
}));

vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(),
    writeFile: vi.fn().mockResolvedValue(undefined),
    mkdir: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

/**
 * Pins `env.DORKOS_PORT` to a literal this file controls, instead of reading
 * whatever `DORKOS_PORT` happens to be set to in the process actually running
 * the suite. Same pattern as `middleware/__tests__/mcp-origin.test.ts` — minus
 * that file's `tunnel-manager` mock, which is safe to skip here: the real
 * singleton's `status.url` defaults to `null` with no tunnel connected, so
 * `resolveTrustedOrigins()` never adds a tunnel origin during this suite.
 *
 * An earlier version derived the expected port from the real `env` (`const
 * TRUSTED_PORT = env.DORKOS_PORT`), which is correct in every environment but
 * proves only that the route and the test AGREE on a port — never that they
 * agree on the RIGHT one. A route that dropped the port from its origin
 * comparison entirely, or compared only the host, would still pass every test
 * in this file, because both sides would drift together. Controlling the
 * input here — and asserting the adjacent, un-pinned port below is refused —
 * makes the port a genuine part of what's under test.
 *
 * This is a PARTIAL stub, not a full replacement of `env`: it supplies only
 * `DORKOS_PORT`, the one field on the path this file exercises (verified by
 * checking every module `../extensions.js` transitively imports for a
 * `env.js` import — only `lib/trusted-origins.ts` has one). One other field
 * is reachable in the same module graph: `services/core/auth/index.ts` reads
 * `env.NODE_ENV` at module scope, which resolves to `undefined` here instead
 * of `'test'`. That's inert for this suite — both values make `isProduction`
 * false, and its only consumers live inside `createAuth()`, which nothing
 * here calls — but a future test that exercises `createAuth()` through this
 * mock would need to widen the stub first.
 */
vi.mock('../../env.js', () => ({ env: { DORKOS_PORT: 7777 } }));

/**
 * `getStaticLocalOrigins()` (`lib/trusted-origins.ts`) composes two of its
 * four trusted origins from `VITE_PORT` — read from the REAL `process.env`,
 * not the mocked `env` module above, because it's a Vite-specific var
 * deliberately outside `env.ts`'s schema. Left ambient, a route that silently
 * stopped consulting `DORKOS_PORT` at all could still pass this entire file
 * whenever the ambient `VITE_PORT` happened to collide with `TRUSTED_PORT` or
 * `TRUSTED_PORT + 1` — the exact #493 failure shape (a value that only looked
 * pinned), one environment variable over. Pin it to neither.
 */
vi.stubEnv('VITE_PORT', '7779');

// CORS lets these test origins through, so each reaches the route's own
// origin bar, which judges against the server's static set and not this list.
vi.stubEnv(
  'DORKOS_CORS_ORIGIN',
  'https://evil.example,http://evil.example,http://localhost:7777.evil.example,http://127.0.0.1:7,http://127.0.0.1:7778,http://evil.example:7777'
);

// The session gate lets every request through: these cases are about the
// routes' own bars, and each one sets the user the gate would have proved
// (`before` below), as the Express version stubbed `res.locals.user`.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));

import request from '@dorkos/test-utils/supertest';
import {
  approvalConfirmationRoutes,
  finishApprovalForTest,
} from './approval-confirmation-driver.js';
import { setTestOwner } from './test-owner.js';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import type { ExtensionRecord, ExtensionRecordPublic } from '@dorkos/extension-api';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { createExtensionsRoutes } from '../extensions.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import {
  ApprovalRefusedError,
  UNPINNABLE_SENTENCE,
  UNREADABLE_SENTENCE,
} from '../../services/extensions/pin/extension-content-pin.js';
import {
  findOperatorOnlyPaths,
  OPERATOR_ONLY_CONFIG_PATHS,
} from '../../services/core/operator/config-write-policy.js';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

/** The literal port `resolveTrustedOrigins()` is pinned to above. */
const TRUSTED_PORT = 7777;

/** Undo the `VITE_PORT` stub so it doesn't leak into other test files. */
afterAll(() => {
  vi.unstubAllEnvs();
});

const DORK_HOME = '/tmp/dork-test';

function stubRecord(overrides: Partial<ExtensionRecord> = {}): ExtensionRecord {
  return {
    id: 'my-ext',
    manifest: { id: 'my-ext', name: 'My Extension', version: '1.0.0' },
    status: 'compiled',
    scope: 'global',
    origin: 'user',
    path: '/fake/extensions/my-ext',
    bundleReady: true,
    hasServerEntry: true,
    hasDataProxy: false,
    ...overrides,
  };
}

function stubPublic(approvedToRun: boolean): ExtensionRecordPublic {
  return {
    id: 'my-ext',
    manifest: { id: 'my-ext', name: 'My Extension', version: '1.0.0' },
    status: 'compiled',
    scope: 'global',
    origin: 'user',
    bundleReady: true,
    hasServerEntry: true,
    hasDataProxy: false,
    approvedToRun,
    shadowedBy: null,
  };
}

describe('PUT /api/extensions/:id/run-approval', () => {
  /**
   * What the card was drawn for: its version and the digest of its files
   * (DOR-3068), which every approval but a dev link's must send.
   */
  const SHOWN_FILES = { version: '1.0.0', expectedDigest: `sha256:${'a'.repeat(64)}` };

  let manager: {
    get: ReturnType<typeof vi.fn>;
    approveToRun: ReturnType<typeof vi.fn>;
    revokeRunApproval: ReturnType<typeof vi.fn>;
    listRecords?: ReturnType<typeof vi.fn>;
    listPublic: ReturnType<typeof vi.fn>;
    listShadowedPublic: ReturnType<typeof vi.fn>;
    requestRefresh: ReturnType<typeof vi.fn>;
    trustOfferFor: ReturnType<typeof vi.fn>;
    readBundle: ReturnType<typeof vi.fn>;
  };
  /** Stands in for `sessionGate`'s resolved user, when login is on. */
  let signedInUser: import('../../services/core/auth/session-gate.js').RequestUser | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    state.authEnabled = false;
    state.extensions = { enabled: ['my-ext'], disabled: [], approvedToRun: [] };
    signedInUser = undefined;

    manager = {
      get: vi.fn().mockReturnValue(stubRecord()),
      approveToRun: vi.fn().mockImplementation(async (id: string) => {
        state.extensions = {
          ...state.extensions,
          approvedToRun: [...state.extensions.approvedToRun, id],
        };
        return stubPublic(true);
      }),
      revokeRunApproval: vi.fn().mockResolvedValue(stubPublic(false)),
      listPublic: vi.fn().mockReturnValue([]),
      listShadowedPublic: vi.fn().mockReturnValue([]),
      requestRefresh: vi.fn(),
      trustOfferFor: vi.fn().mockReturnValue(null),
      readBundle: vi.fn().mockImplementation(async (id: string) =>
        // Mirrors the real `ExtensionManager.readBundle` gate: an extension a
        // person has not approved has no bundle to serve.
        state.extensions.approvedToRun.includes(id) ? 'export function activate() {}' : null
      ),
    };

    fixtureTarget.mount(
      honoGroupListener(
        [
          {
            path: '/api/extensions',
            routes: createExtensionsRoutes({
              manager: manager as unknown as Parameters<
                typeof createExtensionsRoutes
              >[0]['manager'],
              dorkHome: DORK_HOME,
              getCwd: () => null,
            }),
          },
          { path: '/api/step-up', routes: approvalConfirmationRoutes('http://localhost:7777') },
          { path: '/', routes: extensionDoorRoutes(manager as never) }, // the mount (DOR-4978)
        ],
        {
          before: async (c, next) => {
            const via = c.req.header('x-test-via');
            if (via === 'own-tunnel' || via === 'managed') markIngress(c.env.incoming, via);
            if (signedInUser) c.set('user', signedInUser as never);
            await next();
          },
        }
      )
    );
  });

  afterEach(() => setTestOwner(null));

  it.each(['own-tunnel', 'managed'] as const)(
    'holds an extension approval from %s before any code is allowed',
    async (via) => {
      setTestOwner('u1');
      signedInUser = { userId: 'u1', credential: 'cookie', sessionId: 'phone' };
      const held = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('Origin', 'http://localhost:7777')
        .set('x-test-via', via)
        .send(SHOWN_FILES);
      expect(held.status).toBe(428);
      expect(manager.approveToRun).not.toHaveBeenCalled();
      expect(state.extensions.approvedToRun).toEqual([]);
      const confirmed = await finishApprovalForTest(fixtureServer, held, 'http://localhost:7777');
      expect(confirmed.status).toBe(200);
      expect(manager.approveToRun).toHaveBeenCalledTimes(1);
    }
  );

  it('refuses a held approval if the mini app changes its powers', async () => {
    setTestOwner('u1');
    signedInUser = { userId: 'u1', credential: 'cookie', sessionId: 'desk' };
    const held = await request(fixtureServer)
      .put('/api/extensions/my-ext/run-approval')
      .send(SHOWN_FILES);
    expect(held.status).toBe(428);
    manager.get.mockReturnValue({
      ...stubRecord(),
      manifest: { ...stubRecord().manifest, version: '2.0.0' },
    });
    const refused = await request(fixtureServer)
      .post(`/api/step-up/${held.body.heldActionId}/password`)
      .set('Origin', 'http://localhost:7777')
      .send({ password: 'made-up approval password' });
    expect(refused.status).toBe(412);
    expect(refused.body.code).toBe('precondition_failed');
    expect(manager.approveToRun).not.toHaveBeenCalled();
  });

  describe('an agent that names itself', () => {
    it('CANNOT approve its own extension, and nothing is written', async () => {
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('x-dorkos-agent', 'agent-token-abc')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(manager.approveToRun).not.toHaveBeenCalled();
      // The decisive assertion: the stored list is untouched, so a refused call
      // leaves nothing behind that a later load could read as consent.
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('CANNOT withdraw an approval either', async () => {
      state.extensions = { ...state.extensions, approvedToRun: ['my-ext'] };

      const res = await request(fixtureServer)
        .delete('/api/extensions/my-ext/run-approval')
        .set('x-dorkos-agent', 'agent-token-abc')
        .send(SHOWN_FILES);

      expect(res.status).toBe(403);
      expect(manager.revokeRunApproval).not.toHaveBeenCalled();
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('is refused the same way when login is ON', async () => {
      state.authEnabled = true;
      signedInUser = { userId: 'u1', credential: 'cookie' };

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('x-dorkos-agent', 'agent-token-abc')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      // Even holding a real person's cookie, a caller that names itself an agent
      // is refused. The two bars are AND, not OR.
      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });
  });

  describe('files that changed after the card was drawn (DOR-3068)', () => {
    it('passes the digest the card showed, and answers 409 stale when the files moved on', async () => {
      manager.approveToRun.mockRejectedValueOnce(
        new ApprovalRefusedError('stale', 'Its files changed since you saw it.')
      );

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ version: '1.0.0', expectedDigest: `sha256:${'a'.repeat(64)}` });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', {
        expectedDigest: `sha256:${'a'.repeat(64)}`,
      });
      expect(res.status).toBe(412);
      expect(res.body).toMatchObject({ code: 'precondition_failed' });
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('answers 409 without the stale code when the folder cannot be pinned', async () => {
      manager.approveToRun.mockRejectedValueOnce(
        new ApprovalRefusedError('unpinnable', UNPINNABLE_SENTENCE)
      );

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'conflict' });
      // The reason alone, one short block (app copy: at most 15 words).
      expect(res.body.detail).toBe(UNPINNABLE_SENTENCE);
      expect(UNPINNABLE_SENTENCE.split(/\s+/).length).toBeLessThanOrEqual(15);
    });
  });

  describe('a caller that strips its agent header', () => {
    it('IS ALLOWED while login is off — the documented residual, not an oversight', async () => {
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(200);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
      // This is the honest state of the default posture: with no accounts there is
      // no cookie, so nothing distinguishes the app from any other loopback
      // caller, and refusing would lock a person out of their own extensions.
      // Identical to `auth.enabled` on `PATCH /api/config` (DOR-505). Turning on
      // Require login closes it — see the next test.
    });

    it('is REFUSED once login is on and it has no session cookie', async () => {
      state.authEnabled = true;
      signedInUser = undefined;

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      // 403, not 401: `requireOperatorCookieUnderLogin` answers "only a person
      // signed in to DorkOS can change this" for every non-cookie caller, whether
      // it is unauthenticated or authenticated by some other means.
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(manager.approveToRun).not.toHaveBeenCalled();
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('is REFUSED with login on when it holds only an API key, not a cookie', async () => {
      state.authEnabled = true;
      signedInUser = { userId: 'u1', credential: 'api-key', credentialId: 'key-1' };

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      // An API key is something a program can hold. A session cookie is the one
      // signal a header-stripping caller cannot fake.
      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });
  });

  describe('a person in the app', () => {
    it('approves with one click while login is off and nobody has registered', async () => {
      // No owner means no password to ask for, so the desk runs it at once (`runOrHold`).
      const res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);

      expect(res.status).toBe(200);
      expect(res.body.heldActionId).toBeUndefined();
      expect(res.body.extension.approvedToRun).toBe(true);
      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', {
        expectedDigest: SHOWN_FILES.expectedDigest,
      });
    });

    it('approves with a session cookie while login is on', async () => {
      state.authEnabled = true;
      signedInUser = { userId: 'u1', credential: 'cookie' };

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(200);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });
  });

  /**
   * A cross-site POST is the one caller that is neither an agent nor the person,
   * and neither of the two bars above sees it. With login off it needs no cookie at
   * all, and CORS does not help: it withholds the RESPONSE, by which time the write
   * has happened. So the routes require a trusted `Origin` whenever a browser sends
   * one.
   */
  /**
   * Remove and Forget (DOR-3541, DOR-3372) carry approving's bar: an agent could
   * otherwise delete the record of what it was allowed, or take an extension off.
   */
  describe('remove and forget', () => {
    it.each([
      ['delete', 'installation', { 'x-dorkos-agent': 'agent-token-abc' }],
      ['post', 'forget', { 'x-dorkos-agent': 'agent-token-abc' }],
      ['delete', 'installation', { origin: 'https://evil.example' }],
      ['post', 'forget', { origin: 'https://evil.example' }],
    ] as const)('refuses %s /%s for %o and changes nothing', async (method, door, headers) => {
      state.extensions = { ...state.extensions, approvedToRun: ['my-ext'] };
      const res = await request(fixtureServer)
        [method](`/api/extensions/my-ext/${door}`)
        .set(headers)
        .send({});
      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('will not forget an extension that is still installed', async () => {
      manager.listRecords = vi.fn().mockReturnValue([stubRecord()]);
      state.extensions = { ...state.extensions, approvedToRun: ['my-ext'] };

      const res = await request(fixtureServer).post('/api/extensions/my-ext/forget').send({});

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'conflict' });
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('lists an approval whose extension is installed nowhere', async () => {
      manager.listRecords = vi.fn().mockReturnValue([]);
      state.extensions = { ...state.extensions, approvedToRun: ['gone'] };

      const res = await request(fixtureServer).get('/api/extensions/stale-approvals');

      expect(res.status).toBe(200);
      expect(res.body.approvals).toEqual([{ id: 'gone', path: null, plugin: null }]);
    });
  });

  /**
   * "Allow all" (DOR-3583) approves several extensions at once, so an agent
   * reaching it would be an agent allowing a whole plugin's code (Security,
   * Nov 8). Same bar as approving one; no MCP tool.
   */
  describe('approve-set', () => {
    const body = {
      plugin: 'marketing',
      members: [
        {
          id: 'my-ext',
          version: '1.0.0',
          expectedDigest: 'digest',
          permissions: { runtime: 'in-process', net: [], run: [], agents: false },
        },
      ],
      setHash: 'hash',
    };

    it('refuses an agent and approves nothing', async () => {
      const res = await request(fixtureServer)
        .post('/api/extensions/approve-set')
        .set('x-dorkos-agent', 'agent-token-abc')
        .send(body);

      expect(res.status).toBe(403);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    it('refuses another site', async () => {
      const res = await request(fixtureServer)
        .post('/api/extensions/approve-set')
        .set('origin', 'https://evil.example')
        .send(body);

      expect(res.status).toBe(403);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    it('refuses a caller with no session cookie once login is on', async () => {
      state.authEnabled = true;
      signedInUser = undefined;

      const res = await request(fixtureServer).post('/api/extensions/approve-set').send(body);

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    it('refuses a set naming an extension no plugin installed', async () => {
      manager.listRecords = vi.fn().mockReturnValue([stubRecord()]);

      const res = await request(fixtureServer).post('/api/extensions/approve-set').send(body);

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'conflict' });
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });
  });

  describe('a page on another site, posting through the person browser', () => {
    it('is refused, and nothing is written', async () => {
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', 'https://evil.example')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(manager.approveToRun).not.toHaveBeenCalled();
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('is refused on revoke too, so nothing can be silently switched off', async () => {
      state.extensions = { ...state.extensions, approvedToRun: ['my-ext'] };

      const res = await request(fixtureServer)
        .delete('/api/extensions/my-ext/run-approval')
        .set('origin', 'https://evil.example')
        .send(SHOWN_FILES);

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('is still refused when login is on and it holds a real session cookie', async () => {
      // The cookie is exactly what a cross-site request would ride on, so the origin
      // bar has to be independent of it rather than a fallback for when it is absent.
      state.authEnabled = true;
      signedInUser = { userId: 'u1', credential: 'cookie' };

      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', 'https://evil.example')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('cannot talk its way in by controlling the Host header (DNS rebinding)', async () => {
      // The bar originally computed the expected origin from `req.headers.host`,
      // which the attacker sets. Under DNS rebinding the browser sends BOTH
      // `Host: evil.example` and `Origin: http://evil.example` — they match, the
      // "same origin as this very request" shortcut fires, and the bar is skipped.
      // An expected value derived from the request cannot judge the request. The
      // allowlist has to be the server's own, which is what `validateMcpOrigin`
      // does, and its docstring names this attack.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('host', 'evil.example')
        .set('origin', 'http://evil.example')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('is not fooled by a host that merely starts with a trusted one', async () => {
      // `http://localhost:<port>.evil.example` is a host the attacker owns. Exact
      // `.includes()` membership refuses it; `some(t => origin.startsWith(t))`
      // would not — that's this direction of "starts with" done wrong. The
      // mirror direction, `some(t => t.startsWith(origin))`, is covered by the
      // next test.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', `http://localhost:${TRUSTED_PORT}.evil.example`)
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('is not fooled by an origin that is merely a prefix of a trusted one', async () => {
      // The mirror image of the case above: `some(t => t.startsWith(origin))`
      // would accept any short origin that happens to be a string-prefix of a
      // trusted one — dropping the port down to a single leading digit still
      // "starts" the full trusted value (7777 starts with 7). Less exploitable
      // in practice than the case above — a browser's Origin is the true origin
      // of the page making the request, so triggering this needs an
      // attacker-controlled service actually listening on a matching prefix
      // port on this machine — but `startsWith` is the wrong operation in
      // either direction, and the suite should say so in both.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', 'http://127.0.0.1:7')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('refuses the opaque `null` origin a sandboxed frame sends', async () => {
      // A sandboxed iframe or a `data:` URL sends the literal string `null`. It is
      // an Origin header, so it is judged, and it is in no allowlist: CORS
      // refuses it before the route's own bar, which would refuse it too.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', 'null')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(res.body.detail).toBe(
        'This instance does not answer to pages from this address. If that is how you reach DorkOS, list it in DORKOS_CORS_ORIGIN, or open DorkOS at its own address.'
      );
      expect(manager.approveToRun).not.toHaveBeenCalled();
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('lets the app through on its own origin', async () => {
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', `http://127.0.0.1:${TRUSTED_PORT}`)
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(200);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('lets the app through on its localhost form too', async () => {
      // getStaticLocalOrigins() trusts both the 127.0.0.1 and localhost forms
      // on DORKOS_PORT. `localhost` is what most operators actually see in
      // their address bar, so it earns its own assertion rather than riding
      // on the 127.0.0.1 case above — dropping it from the trusted set would
      // otherwise leave this whole file green while breaking real apps.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', `http://localhost:${TRUSTED_PORT}`)
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(200);
      expect(state.extensions.approvedToRun).toEqual(['my-ext']);
    });

    it('refuses the very next port, proving the port is compared and not merely present', async () => {
      // TRUSTED_PORT is pinned above, so this is the one case that could not
      // pass by accident: 7778 is a real, well-formed loopback origin, one
      // port off the one DorkOS actually trusts. Accepting it would mean the
      // comparison ignores the port (or compares it loosely) rather than
      // matching the exact origin the server itself composed.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', `http://127.0.0.1:${TRUSTED_PORT + 1}`)
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('refuses the trusted port on an untrusted host, proving the host is compared too', async () => {
      // The port-only mirror of the case above: an attacker picks their own
      // port, so if the comparison only checked the port, an attacker serving
      // their page on port 7777 would sail through. `evil.example:7777` is
      // exactly that — the right port, the wrong host — and it must be
      // refused for the port-adjacency test above to mean what it claims.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .set('origin', `http://evil.example:${TRUSTED_PORT}`)
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(403);
      expect(state.extensions.approvedToRun).toEqual([]);
    });

    it('lets a caller with no Origin header through, because only browsers send one', async () => {
      // curl, the CLI, and the desktop shell send no Origin. Refusing them would
      // block the person without stopping the attack, since the header is set by the
      // browser and cannot be forged by the page.
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');

      expect(res.status).toBe(200);
    });
  });

  // DOR-2686: the card echoes the permission set it showed; a manifest that
  // changed what it asks for while the card was on screen is refused as stale.
  describe('the permission set the card showed', () => {
    const MAIL_MANIFEST = {
      id: 'my-ext',
      name: 'My Extension',
      version: '1.0.0',
      serverCapabilities: {
        serverEntry: './server.ts',
        runtime: 'subprocess',
        allow: { net: ['a.example.com', 'b.example.com'], run: ['git'], agents: false },
      },
    } as unknown as ExtensionRecord['manifest'];
    const SHOWN = {
      runtime: 'subprocess',
      net: ['b.example.com', 'a.example.com'],
      run: ['git'],
      agents: false,
    };

    // Purpose: the same set (in any order) approves.
    it('approves when the echo matches what it declares now', async () => {
      manager.get.mockReturnValue(stubRecord({ manifest: MAIL_MANIFEST }));
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ ...SHOWN_FILES, permissions: SHOWN });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(200);
      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', {
        expectedDigest: SHOWN_FILES.expectedDigest,
      });
    });

    // Purpose: a host added since the card was drawn makes the yes stale, and
    // nothing is approved.
    it('refuses as stale when it declares a host the card did not show', async () => {
      manager.get.mockReturnValue(
        stubRecord({
          manifest: {
            ...MAIL_MANIFEST,
            serverCapabilities: {
              ...MAIL_MANIFEST.serverCapabilities!,
              allow: { net: ['a.example.com', 'b.example.com', 'c.example.com'], run: ['git'] },
            },
          } as ExtensionRecord['manifest'],
        })
      );
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ ...SHOWN_FILES, permissions: SHOWN });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(412);
      expect(res.body).toMatchObject({ code: 'precondition_failed' });
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    // Purpose: a copy that narrowed since the card asks for nothing the person
    // did not see, so the yes stands (the approval records what it declares
    // now). Fails if the echo is compared for equality instead of coverage.
    it('approves a copy that narrowed since the card', async () => {
      manager.get.mockReturnValue(
        stubRecord({
          manifest: {
            ...MAIL_MANIFEST,
            serverCapabilities: {
              ...MAIL_MANIFEST.serverCapabilities!,
              allow: { net: ['a.example.com'] },
            },
          } as ExtensionRecord['manifest'],
        })
      );
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ ...SHOWN_FILES, permissions: SHOWN });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(200);
      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', {
        expectedDigest: SHOWN_FILES.expectedDigest,
      });
    });

    // Purpose: a card that showed "runs separately" cannot approve a copy that
    // now runs inside DorkOS.
    it('refuses as stale when it moved back inside DorkOS', async () => {
      manager.get.mockReturnValue(stubRecord());
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ ...SHOWN_FILES, permissions: SHOWN });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(412);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });
  });

  describe('the files the person was shown (DOR-3068)', () => {
    it('refuses a yes that names no files as out of date, and turns nothing on', async () => {
      manager.get.mockReturnValue(stubRecord({ currentDigest: `sha256:${'b'.repeat(64)}` }));
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({ version: '1.0.0' });
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(412);
      expect(res.body).toMatchObject({ code: 'precondition_failed' });
      expect(res.body.detail).toBe(
        'This extension changed since you saw it. Nothing was turned on.'
      );
      expect(manager.approveToRun).not.toHaveBeenCalled();
      const asked_empty = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({});
      const empty = await finishApprovalForTest(
        fixtureServer,
        asked_empty,
        'http://localhost:7777'
      );
      expect(empty.status).toBe(412);
    });

    it('says in plain words why a copy DorkOS cannot check cannot be turned on', async () => {
      // No digest: its folder links outside itself (or cannot be read whole).
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({});
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'conflict' });
      // The stub's folder is not on disk: DorkOS could not read it, which is
      // its own plain sentence, not the one about links.
      expect(res.body.detail).toBe(UNREADABLE_SENTENCE);
      expect(UNREADABLE_SENTENCE.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(res.body.detail).not.toMatch(/digest/i);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    it('approves a dev link by path alone, with no digest', async () => {
      manager.get.mockReturnValue(stubRecord({ devLink: { path: '/work/my-ext' } }));
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send({});
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(200);
      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', { expectedDigest: undefined });
    });

    it('hands the digest to the manager, which compares it with the files now', async () => {
      setTestOwner('u1');
      signedInUser = { userId: 'u1', credential: 'cookie', sessionId: 'desk' };
      const held = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      expect(held.status).toBe(428);
      expect(manager.approveToRun).not.toHaveBeenCalled();
      await finishApprovalForTest(fixtureServer, held, 'http://localhost:7777');
      expect(manager.approveToRun).toHaveBeenCalledWith('my-ext', {
        expectedDigest: SHOWN_FILES.expectedDigest,
      });
    });
  });

  describe('inputs that are not an approvable extension', () => {
    it('rejects an id that is not a valid extension id', async () => {
      const res = await request(fixtureServer)
        .put('/api/extensions/..%2Fetc/run-approval')
        .send(SHOWN_FILES);
      expect(res.status).toBe(400);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });

    it('404s an extension that does not exist', async () => {
      manager.get.mockReturnValue(undefined);
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(404);
    });

    it('409s a core extension, which is exempt by origin and has nothing to approve', async () => {
      manager.get.mockReturnValue(stubRecord({ origin: 'core' }));
      const asked_res = await request(fixtureServer)
        .put('/api/extensions/my-ext/run-approval')
        .send(SHOWN_FILES);
      const res = await finishApprovalForTest(fixtureServer, asked_res, 'http://localhost:7777');
      expect(res.status).toBe(409);
      expect(manager.approveToRun).not.toHaveBeenCalled();
    });
  });
});

describe('GET /api/extensions/:id/bundle', () => {
  /**
   * The client bundle is the second way extension code runs, and serving it before
   * the person decided handed an agent same-origin JavaScript on the app page —
   * which carries the person's session, and can therefore POST the approval for the
   * agent's OWN server code. The gate is inside `ExtensionManager.readBundle`
   * because this route is the only way a bundle reaches a browser; what this test
   * pins is that the route honours it rather than falling back to something else.
   */
  let manager: {
    readBundle: ReturnType<typeof vi.fn>;
    listPublic: ReturnType<typeof vi.fn>;
    listShadowedPublic: ReturnType<typeof vi.fn>;
    requestRefresh: ReturnType<typeof vi.fn>;
    trustOfferFor: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.extensions = { enabled: ['my-ext'], disabled: [], approvedToRun: [] };

    manager = {
      readBundle: vi
        .fn()
        .mockImplementation(async (id: string) =>
          state.extensions.approvedToRun.includes(id) ? 'export function activate() {}' : null
        ),
      listPublic: vi.fn().mockReturnValue([]),
      listShadowedPublic: vi.fn().mockReturnValue([]),
      requestRefresh: vi.fn(),
      trustOfferFor: vi.fn().mockReturnValue(null),
    };

    fixtureTarget.mount(
      honoGroupListener({
        path: '/api/extensions',
        routes: createExtensionsRoutes({
          manager: manager as unknown as Parameters<typeof createExtensionsRoutes>[0]['manager'],
          dorkHome: DORK_HOME,
          getCwd: () => null,
        }),
      })
    );
  });

  it('serves nothing for an extension the person has not approved', async () => {
    const res = await request(fixtureServer).get('/api/extensions/my-ext/bundle');

    expect(res.status).toBe(404);
    expect(res.text).not.toContain('activate');
  });

  it('serves it once the person approves', async () => {
    state.extensions = { ...state.extensions, approvedToRun: ['my-ext'] };

    const res = await request(fixtureServer).get('/api/extensions/my-ext/bundle');

    expect(res.status).toBe(200);
    expect(res.text).toContain('activate');
  });
});

describe('the config side door', () => {
  it('classifies extensions.approvedToRun as operator-only', () => {
    // Without this, `PATCH /api/config` and `operator.config_patch` would both let
    // an agent write the field directly and the route bars above would be theater.
    expect(OPERATOR_ONLY_CONFIG_PATHS).toContain('extensions.approvedToRun');
  });

  it('catches a patch aimed at the field, however it is spelled', () => {
    expect(findOperatorOnlyPaths({ extensions: { approvedToRun: ['my-ext'] } })).toContain(
      'extensions.approvedToRun'
    );
    // Stopping short of the leaf must not slip past: replacing the whole
    // `extensions` subtree would drop every approval just as effectively.
    expect(findOperatorOnlyPaths({ extensions: {} })).toContain('extensions.approvedToRun');
    expect(findOperatorOnlyPaths({ extensions: true })).toContain('extensions.approvedToRun');
  });
});
