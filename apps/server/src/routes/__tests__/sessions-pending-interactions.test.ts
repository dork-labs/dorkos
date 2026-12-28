/**
 * `GET /api/sessions/pending-interactions`, and who may answer what it lists.
 *
 * Two things are under test here and neither is reachable below the route:
 *
 * - the LIST — one envelope per parked prompt, `roomId` only where a room owns
 *   the session, and `remainingMs` recomputed at read rather than frozen at
 *   emit; and that it resolves ahead of `GET /:id`, which Express 5 would
 *   otherwise match `pending-interactions` against as a session id;
 * - the ANSWER GUARD — six routes × three callers, the whole security surface
 *   of `requirePersonToAnswer`. Broadcasting the Ask to every route made these
 *   endpoints reachable from everywhere, and DOR-609's lesson is that _who
 *   acted_ is not _who may_.
 *
 * The thirty authority cases are written out rather than reduced to one loop
 * over a table with one assertion in it, because each row is a different
 * sentence about the same rule and a reader has to be able to see which one
 * broke: five callers × six routes.
 *
 * **The mount is the router behind stand-ins for the two middlewares that sit in
 * front of it**, not `createApp()`. `sessionGate` and the agent-identity
 * resolver both write onto `res.locals`, and a case has to present exactly one
 * credential — a real gate under login-on refuses every request before the
 * route is reached, which would make the interesting rows unreachable. The raw
 * `X-DorkOS-Agent` header is NOT stubbed: `readCallerAuthority` reads it
 * directly, which is the whole point of the unresolved-token row.
 *
 * Seeded defects, each run and each red before the fix:
 *
 * - Remove `requirePersonToAnswer` from any one route → both refusal rows for
 *   that route answer 200.
 * - Register the list route after `/:id` → the request 404s as a session id.
 * - Freeze `remainingMs` at emit (return the tracked value instead of asking
 *   the selector) → "recomputed at read time" goes red.
 * - Drop the `answeredBy` argument from any one of the six calls → that route's
 *   naming rows go red.
 * - Return a constant from `answeredBy` instead of reading what this install
 *   knows → all six "names nobody" rows go red and all six named rows stay
 *   green, which is the pair that tells a resolved name from an invented one.
 * - Remove the try/catch around `answeredBy` → all six "answers the prompt
 *   anyway when the name lookup throws" rows 500.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';

let fakeRuntime: FakeAgentRuntime;
/** Whether the install has local login turned on, per case. */
let loginEnabled = false;

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getDefault: vi.fn(() => fakeRuntime),
    get: vi.fn(() => fakeRuntime),
    getAllCapabilities: vi.fn(() => ({})),
    getDefaultType: vi.fn(() => 'fake'),
    resolveForSession: vi.fn(async () => fakeRuntime),
    getSessionRuntimeType: vi.fn(async () => 'fake'),
    persistSessionRuntime: vi.fn(async () => {}),
    has: vi.fn(() => true),
    listRuntimes: vi.fn(() => [fakeRuntime]),
  },
  RuntimeNotRegisteredError: class RuntimeNotRegisteredError extends Error {},
}));

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

/** What this install has been told to call the person, per case. */
let profileDisplayName: string | null = null;
/** The account the answer routes resolve a name from, per case. */
let ownerAccount: { id: string; name: string } | null = null;
/** When set, the account lookup throws instead of answering. */
let accountLookupError: Error | null = null;
/** The owner's browser session at this computer. */
const OWNER_SESSION = { userId: 'user_owner', credential: 'cookie' as const };

// The auth barrel is left REAL except for the two readers the answer routes
// consult for a name: the router imports the rest of it, and a wholesale mock
// would decide more than this file is about. `readOwnerAccount` and
// `getUserById` both return null against an uninitialized auth db, so a case
// that wants an account has to say so.
vi.mock('../../services/core/auth/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: vi.fn(() => {
    if (accountLookupError) throw accountLookupError;
    return ownerAccount;
  }),
  getUserById: vi.fn(() => {
    if (accountLookupError) throw accountLookupError;
    return ownerAccount ? { ...ownerAccount, email: 'owner@example.test' } : null;
  }),
}));

// `requireOperatorCookieUnderLogin` reads `auth.enabled` from here, which is the
// only thing that decides whether a per-user API key is refused; `answeredBy`
// reads `profile.displayName`, which is what the receipt prints.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => {
      if (key === 'auth') return { enabled: loginEnabled };
      if (key === 'profile') return { displayName: profileDisplayName };
      return null;
    }),
    set: vi.fn(),
  },
}));

// The `/api` chain's session gate would refuse a caller with no credential
// once login is on; each case stands in for what the gate resolved instead,
// through `buildApp`'s `user`.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {},
}));

import type { Server } from 'node:http';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createSessionRoutes, type SessionRouteDeps } from '../sessions.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import {
  disposeProjector,
  getOrCreateProjector,
  type RawSessionEvent,
} from '../../services/session/index.js';
import { setSessionListSpaceView } from '../../services/session/catalog/session-list-space-view.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): this file tests each door's own answer to a key, so its key reaches all chats.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

const SESSION_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_SESSION_ID = '00000000-0000-4000-8000-000000000002';
const TIMEOUT_MS = 10 * 60 * 1000;
const PARK_CEILING_MS = 4 * 60 * 60 * 1000;
const target = swappableServer();

/**
 * Mount the REAL router behind the middleware the app puts in front of it.
 *
 * `sessionGate` attaches the resolved user to `res.locals.user` and the agent
 * middleware resolves an `X-DorkOS-Agent` token; both are stood in for here so a
 * case can present exactly one credential. The header itself is NOT stubbed —
 * `readCallerAuthority` reads the raw header, and a token that resolves to
 * nothing still means a machine is calling.
 *
 * @param options - The room bindings the list route joins against, the
 *   signed-in identity when a case has one, and the agent the identity
 *   middleware resolved when a case presents a token that verifies.
 */
function buildApp(
  options: {
    user?: RequestUser;
    agentIdentity?: { agentId: string };
    bindings?: Record<string, { roomId: string; authorId: string }>;
  } = {}
): Server {
  const deps: SessionRouteDeps = {};
  if (options.bindings) {
    deps.roomSessionBindings = {
      bindingForSession: (sessionId: string) => {
        const binding = options.bindings?.[sessionId];
        return binding ? { ...binding, sessionId } : undefined;
      },
    } as unknown as SessionRouteDeps['roomSessionBindings'];
  }
  return target.mount(
    honoGroupListener(
      [
        // The list is `sessions.list_pending_interactions` on the capability mount (DOR-4978).
        capabilityGroup(chatWindowDomain),
        { path: '/api/sessions', routes: createSessionRoutes(deps) },
      ],
      {
        before: (c, next) => {
          if (options.user) c.set('user', options.user);
          if (options.agentIdentity) {
            c.set('agentIdentity', options.agentIdentity as never);
          }
          return next();
        },
      }
    )
  );
}

/** Park a session on a permission prompt, as a runtime does. */
function park(sessionId: string, cwd: string, id: string, startedAt = Date.now()): void {
  getOrCreateProjector(sessionId, cwd).ingest({
    type: 'approval_required',
    id,
    startedAt,
    remainingMs: TIMEOUT_MS,
    timeoutMs: TIMEOUT_MS,
    toolName: 'Bash',
    input: JSON.stringify({ command: 'pnpm verify' }),
    hasSuggestions: false,
  } as unknown as RawSessionEvent);
}

beforeEach(() => {
  fakeRuntime = new FakeAgentRuntime();
  loginEnabled = false;
  profileDisplayName = null;
  ownerAccount = null;
  accountLookupError = null;
  vi.clearAllMocks();
  disposeProjector(SESSION_ID);
  disposeProjector(OTHER_SESSION_ID);
});

// The agent callers below act on agent work, so the session read guard
// (`routes/session-read-guard.ts`) lets them through to the rule under test.
beforeEach(() => {
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
});
afterEach(() => {
  resetSessionVisibility();
});

describe('GET /api/sessions/pending-interactions', () => {
  it('answers one envelope per parked session', async () => {
    park(SESSION_ID, '/work/alpha', 'tc-1');
    park(OTHER_SESSION_ID, '/work/beta', 'tc-2');

    const res = await request(buildApp()).get('/api/sessions/pending-interactions');

    expect(res.status).toBe(200);
    expect(res.body.interactions).toHaveLength(2);
    expect(res.body.interactions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: SESSION_ID,
          cwd: '/work/alpha',
          interaction: expect.objectContaining({ id: 'tc-1', type: 'approval' }),
        }),
      ])
    );
  });

  it('names the room only for a session a room owns', async () => {
    park(SESSION_ID, '/work/alpha', 'tc-1');
    park(OTHER_SESSION_ID, '/work/beta', 'tc-2');
    const app = buildApp({
      bindings: { [SESSION_ID]: { roomId: 'room-7', authorId: 'author-ana' } },
    });

    const res = await request(app).get('/api/sessions/pending-interactions');

    const byId = Object.fromEntries(
      res.body.interactions.map((row: { sessionId: string }) => [row.sessionId, row])
    );
    expect(byId[SESSION_ID]).toMatchObject({ roomId: 'room-7', roomAuthorId: 'author-ana' });
    expect(byId[OTHER_SESSION_ID]).not.toHaveProperty('roomId');
  });

  it('names the agent each chat is recorded for, or nobody', async () => {
    setSessionListSpaceView({
      audience: () => () => true,
      projectOf: () => undefined,
      agentOf: (sessionId) => (sessionId === SESSION_ID ? '/agents/ana' : null),
    });
    park(SESSION_ID, '/work/alpha', 'tc-1');
    park(OTHER_SESSION_ID, '/work/beta', 'tc-2');

    const res = await request(buildApp()).get('/api/sessions/pending-interactions');
    setSessionListSpaceView(undefined);

    const named = res.body.interactions.map((row: { sessionId: string; agentPath: unknown }) => [
      row.sessionId,
      row.agentPath,
    ]);
    expect(Object.fromEntries(named)).toEqual({
      [SESSION_ID]: '/agents/ana',
      [OTHER_SESSION_ID]: null,
    });
  });

  it('recomputes the time left at read, rather than repeating what was emitted', async () => {
    // The prompt declared ten minutes and has been waiting four. A frozen
    // `remainingMs` would still say ten, and every card in the fleet would draw
    // a full bar over an ask with six minutes to live.
    park(SESSION_ID, '/work/alpha', 'tc-1', Date.now() - 4 * 60_000);

    const res = await request(buildApp()).get('/api/sessions/pending-interactions');

    const [row] = res.body.interactions;
    expect(row.interaction.remainingMs).toBeLessThanOrEqual(6 * 60_000);
    expect(row.interaction.remainingMs).toBeGreaterThan(6 * 60_000 - 5_000);
  });

  it('reports a prompt whose countdown ran out as parked, with no budget to draw', async () => {
    // Spec `ask-parks-on-timeout`: past the countdown the agent is waiting, not
    // gone. The fleet-wide list is where every surface outside the transcript
    // learns that, and a card draws no draining bar without a `timeoutMs`.
    park(SESSION_ID, '/work/alpha', 'tc-parked', Date.now() - TIMEOUT_MS - 60_000);

    const res = await request(buildApp()).get('/api/sessions/pending-interactions');

    expect(res.body.interactions).toHaveLength(1);
    const { interaction } = res.body.interactions[0];
    expect(interaction).toMatchObject({ id: 'tc-parked', parked: true });
    expect(interaction).not.toHaveProperty('timeoutMs');
    expect(interaction.remainingMs).toBeLessThanOrEqual(PARK_CEILING_MS - TIMEOUT_MS - 60_000);
    expect(interaction.remainingMs).toBeGreaterThan(PARK_CEILING_MS - TIMEOUT_MS - 65_000);
  });

  it('leaves out a prompt that waited past the park ceiling', async () => {
    park(SESSION_ID, '/work/alpha', 'tc-stale', Date.now() - PARK_CEILING_MS - 1_000);

    const res = await request(buildApp()).get('/api/sessions/pending-interactions');

    expect(res.body.interactions).toEqual([]);
  });

  it('resolves ahead of GET /:id, rather than as a session called "pending-interactions"', async () => {
    // The one ordering trap in the route file: Express 5 matches in
    // registration order, and `/:id` would swallow this path. A 400 for an
    // invalid session id is what the failure looks like.
    const res = await request(buildApp()).get('/api/sessions/pending-interactions');

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('interactions');
  });

  describe('who may SEE the list', () => {
    /**
     * Every parked session's id, as this caller is shown them.
     *
     * @param app - The app carrying the caller's credentials.
     * @param headers - Raw headers the middleware stand-in does not cover.
     */
    async function listedFor(
      app: Server,
      headers: Record<string, string> = {}
    ): Promise<{ status: number; sessionIds: string[] }> {
      const req = request(app).get('/api/sessions/pending-interactions');
      for (const [name, value] of Object.entries(headers)) req.set(name, value);
      const res = await req;
      return {
        status: res.status,
        sessionIds: res.body.interactions.map((row: { sessionId: string }) => row.sessionId),
      };
    }

    beforeEach(() => {
      park(SESSION_ID, '/work/alpha', 'tc-1');
      park(OTHER_SESSION_ID, '/work/beta', 'tc-2');
    });

    it('shows a person in the cockpit every parked Ask, with login off', async () => {
      const { status, sessionIds } = await listedFor(buildApp());

      expect(status).toBe(200);
      expect(sessionIds.sort()).toEqual([SESSION_ID, OTHER_SESSION_ID].sort());
    });

    it('shows a signed-in person every parked Ask, with login on', async () => {
      loginEnabled = true;
      const app = buildApp({ user: { userId: 'user_owner', credential: 'cookie' } });

      const { status, sessionIds } = await listedFor(app);

      expect(status).toBe(200);
      expect(sessionIds.sort()).toEqual([SESSION_ID, OTHER_SESSION_ID].sort());
    });

    it('shows a per-user API key every parked Ask, because seeing is not answering', async () => {
      // A program holding one of the person's keys already reads the identical
      // detail off `GET /api/sessions/:id/events`. Withholding it here would
      // break an integration and protect nothing — and it still cannot answer,
      // which the guard cases above prove.
      loginEnabled = true;
      const app = buildApp({
        user: { userId: 'user_program', credential: 'api-key', credentialId: 'key-program' },
      });

      const { status, sessionIds } = await listedFor(app);

      expect(status).toBe(200);
      expect(sessionIds.sort()).toEqual([SESSION_ID, OTHER_SESSION_ID].sort());
    });

    it('shows a resolved agent nothing, and says so as an empty list rather than a refusal', async () => {
      // The capability this closes: one request listed every pending shell
      // command in every project on the machine. A 403 would tell a machine
      // that Asks exist, so the answer is 200 with nothing in it — the rooms
      // domain's own rule, "not a member answers exactly as no such room".
      const app = buildApp({ agentIdentity: { agentId: 'agent_ana' } });

      const { status, sessionIds } = await listedFor(app, { 'X-DorkOS-Agent': 'tok_ana' });

      expect(status).toBe(200);
      expect(sessionIds).toEqual([]);
    });

    it('shows a caller whose agent token resolved to nothing the same empty list', async () => {
      // A revoked or expired agent is still a machine.
      const { status, sessionIds } = await listedFor(buildApp(), {
        'X-DorkOS-Agent': 'a-token-that-resolves-to-nothing',
      });

      expect(status).toBe(200);
      expect(sessionIds).toEqual([]);
    });

    it('withholds a room-bound Ask from an agent too, not just an unbound one', async () => {
      const app = buildApp({
        agentIdentity: { agentId: 'agent_ana' },
        bindings: { [SESSION_ID]: { roomId: 'room-7', authorId: 'author-ana' } },
      });

      const { sessionIds } = await listedFor(app, { 'X-DorkOS-Agent': 'tok_ana' });

      expect(sessionIds).toEqual([]);
    });
  });
});

describe('who may answer a prompt', () => {
  /**
   * The six kinds of answer the one door takes (DOR-4982), each with a body it
   * accepts and how many prompts that body answers: two for a batch, one for the rest.
   */
  const ANSWER_ROUTES = [
    { name: 'approve', body: { kind: 'approve', toolCallId: 'tc-1' }, answers: 1 },
    { name: 'deny', body: { kind: 'deny', toolCallId: 'tc-1' }, answers: 1 },
    {
      name: 'approve-batch',
      body: { kind: 'approve-batch', toolCallIds: ['tc-1', 'tc-2'] },
      answers: 2,
    },
    {
      name: 'deny-batch',
      body: { kind: 'deny-batch', toolCallIds: ['tc-1', 'tc-2'] },
      answers: 2,
    },
    {
      name: 'answer',
      body: { kind: 'answer', toolCallId: 'tc-1', answers: { '0': 'Blue' } },
      answers: 1,
    },
    {
      name: 'elicitation',
      body: { kind: 'elicitation', interactionId: 'tc-1', action: 'accept' },
      answers: 1,
    },
  ] as const;

  beforeEach(() => {
    fakeRuntime.approveTool.mockReturnValue(true);
    fakeRuntime.submitAnswers.mockReturnValue(true);
    fakeRuntime.submitElicitation.mockReturnValue(true);
  });

  /**
   * The options object each call to the runtime carried, one per answered
   * prompt — two of them for the batch routes, which answer a stack at once.
   *
   * Reads the spy the route actually reached rather than assuming which one, so
   * a route wired to the wrong runtime method fails here instead of quietly
   * asserting nothing.
   *
   * @param name - Which of the six kinds the case sent.
   */
  function answerArgs(name: (typeof ANSWER_ROUTES)[number]['name']): unknown[] {
    if (name === 'answer') {
      return fakeRuntime.submitAnswers.mock.calls.map((call) => call.at(3));
    }
    if (name === 'elicitation') {
      return fakeRuntime.submitElicitation.mock.calls.map((call) => call.at(4));
    }
    return fakeRuntime.approveTool.mock.calls.map((call) => call.at(3));
  }

  for (const route of ANSWER_ROUTES) {
    describe(`POST /api/sessions/:id/answers (${route.name})`, () => {
      it('lets a person in the cockpit answer', async () => {
        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(200);
      });

      it('refuses a caller presenting an agent identity, for a prompt it did not raise', async () => {
        // The requester-never-self-approves rule, made structural: the path is
        // not reachable by anything calling itself an agent, so there is no id
        // to compare and none to spoof. The token here resolves to no agent at
        // all — a revoked or expired one still means a machine is calling.
        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .set('X-DorkOS-Agent', 'a-token-that-resolves-to-nothing')
          .send(route.body);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
        expect(fakeRuntime.approveTool).not.toHaveBeenCalled();
        expect(fakeRuntime.submitAnswers).not.toHaveBeenCalled();
        expect(fakeRuntime.submitElicitation).not.toHaveBeenCalled();
      });

      it('refuses whoever is holding the approval token, because that is the requester', async () => {
        // The other half of "the requester never answers": an approval token is
        // the retry secret, and only the caller that ASKED holds one.
        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .set('X-DorkOS-Approval', 'a-retry-secret')
          .send(route.body);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      });

      it('answers 401 under login-on when nothing proved who is calling', async () => {
        // `sessionGate` normally refuses this before the route sees it; the
        // route checks again so the guarantee belongs to the endpoint rather
        // than to the middleware order.
        loginEnabled = true;
        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(401);
        expect(res.body.code).toBe('unauthenticated');
      });

      it('refuses a per-user API key while login is on', async () => {
        // An agent legitimately holds one of the person's keys — it is how a
        // Codex or OpenCode agent reaches the operator surface at all — so a
        // credential that is not a browser session cannot answer for them.
        loginEnabled = true;
        const app = buildApp({
          user: { userId: 'user_program', credential: 'api-key', credentialId: 'key-program' },
        });

        const res = await request(app).post(`/api/sessions/${SESSION_ID}/answers`).send(route.body);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
        expect(res.body.detail).toContain('Open DorkOS and answer it there.');
      });

      it('lets a signed-in person with a session cookie answer while login is on', async () => {
        loginEnabled = true;
        const app = buildApp({ user: { userId: 'user_owner', credential: 'cookie' } });

        const res = await request(app).post(`/api/sessions/${SESSION_ID}/answers`).send(route.body);

        expect(res.status).toBe(200);
      });

      it('hands the runtime the account name, ahead of the one in config', async () => {
        // DOR-1355. The name is resolved HERE, from what this install knows
        // about the person, and never taken off the request — a caller that
        // could name itself could sign somebody else's decision. Everything
        // downstream only relays it, so this call is where it becomes true.
        // Account first is the precedence `resolveOperatorProfile` defines, so
        // the receipt and the roster cannot call one person two different things.
        ownerAccount = { id: 'user_owner', name: 'Ada Lovelace' };
        profileDisplayName = 'Ada from config';

        // Once an owner exists, the person answers from their session (DOR-3330).
        const res = await request(buildApp({ user: OWNER_SESSION }))
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(200);
        const args = answerArgs(route.name);
        expect(args).toHaveLength(route.answers);
        for (const arg of args) expect(arg).toMatchObject({ answeredBy: 'Ada Lovelace' });
      });

      it('falls back to the config name when there is no account', async () => {
        profileDisplayName = 'Ada';

        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(200);
        for (const arg of answerArgs(route.name)) {
          expect(arg).toMatchObject({ answeredBy: 'Ada' });
        }
      });

      it('answers the prompt anyway when the name lookup throws', async () => {
        // Two disk reads for a cosmetic label sit inside the path that decides
        // whether a tool runs. A locked database costs the receipt its name and
        // must not cost the person their answer.
        accountLookupError = new Error('database is locked');

        // A failed lookup reads as an owner, so the person answers from their session.
        const res = await request(buildApp({ user: OWNER_SESSION }))
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(200);
        const args = answerArgs(route.name);
        expect(args).toHaveLength(route.answers);
        for (const arg of args) expect(arg).not.toHaveProperty('answeredBy');
      });

      it('names nobody when this install has never been told a name', async () => {
        // The receipt then reads "Already answered at 2:01", which stays true.
        // A placeholder here would print "Already answered by You" in a window
        // that was not the one that answered.
        const res = await request(buildApp())
          .post(`/api/sessions/${SESSION_ID}/answers`)
          .send(route.body);

        expect(res.status).toBe(200);
        const args = answerArgs(route.name);
        expect(args).toHaveLength(route.answers);
        for (const arg of args) expect(arg).not.toHaveProperty('answeredBy');
      });
    });
  }
});
