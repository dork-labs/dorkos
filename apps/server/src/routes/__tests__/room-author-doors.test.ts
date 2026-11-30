/**
 * The caller's room author on the capability mount (ADR 261125-114705,
 * amendment 13; DOR-4978), through the five routes that moved with it and
 * through probe capabilities that show the value itself.
 *
 * - **Parity.** Each of the five routes answers each caller kind the same
 *   status and code its hand route did. The table below was recorded from the
 *   hand routes (run side by side with the mount before they were deleted, with
 *   the sentences too) and is what the mount must keep.
 * - **Agreement**, **only the REST path**, **the response is the refusal** and
 *   **lazy**: the rules of amendment 13, one block each below. Each row was run
 *   red against the code it guards.
 *
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { logger } from '../../lib/logger.js';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDomain,
} from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { memberDirectory } from '../../services/core/member-checks/member-directory.js';
import { profileDoorDomain } from '../../services/identity/doors/profile-capabilities.js';
import { readStateDoorDomain } from '../../services/identity/doors/read-state-capability.js';
import {
  ANA_PATH,
  CALLER_KINDS,
  roomAuthorInstall,
  type CallerKind,
} from './room-author-harness.js';
import { roomAuthorPassFor } from '../room-author-pass.js';
import { roomAuthorContext } from '../../services/core/capabilities/context/room-author.js';
import { buildCaller } from '../../services/core/capabilities/context/caller.js';
import type { RequestFacts } from '../../http/request-facts.js';
import { configManager } from '../../services/core/config-manager.js';
import { callerOfRequest } from '../capability-caller.js';
import { env } from '../../env.js';

/** The header a held call's retry carries. */
const APPROVAL_HEADER = 'X-DorkOS-Approval';

/** A request at this computer with no session, as bare facts; `via` marks another way in. */
function facts(extra: Partial<RequestFacts> = {}): RequestFacts {
  return {
    headers: { host: `localhost:${env.DORKOS_PORT}` },
    peerAddress: '127.0.0.1',
    ingress: 'direct',
    agentIdentity: undefined,
    user: undefined,
    ...extra,
  } as unknown as RequestFacts;
}
const ANA_FACTS = facts({
  agentIdentity: { agentPath: ANA_PATH, displayName: 'Ana', createdAt: new Date(0).toISOString() },
});
const PERSON_REQUEST = facts();

/** The caller `context.caller` would name for these facts. */
function callerOf(facts: RequestFacts) {
  return buildCaller(facts, {
    isPerson: () => true,
    ownerAccountId: () => null,
    agentIdAt: () => 'ULID_ANA',
  });
}

/** What a probe saw: who `context.caller` names, and the author or why there is none. */
const seen = z.unknown();

/** Probes that hand back the two values, at each declared access. */
const probeDomain: CapabilityDomain = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.whose_read',
      title: 'Whose row, reading',
      description: 'Test probe.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      roomAuthorAccess: 'read',
      input: z.object({}).catchall(z.unknown()),
      output: seen,
      surfaces: { http: { method: 'get', path: '/api/probe/read' } },
      invoke: async (_deps, _input, context) => {
        const author = context.roomAuthor ? context.roomAuthor() : 'absent';
        // Asked twice, worked out once.
        if (context.roomAuthor) context.roomAuthor();
        return { caller: context.caller ?? null, author };
      },
    }),
    defineCapability({
      id: 'probe.whose_read_by_put',
      title: 'Whose row, reading by a write method',
      description: 'Test probe.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      roomAuthorAccess: 'read',
      input: z.object({}).catchall(z.unknown()),
      output: seen,
      surfaces: { http: { method: 'put', path: '/api/probe/read' } },
      invoke: async (_deps, _input, context) => ({
        caller: context.caller ?? null,
        author: context.roomAuthor?.(),
      }),
    }),
    defineCapability({
      id: 'probe.whose_write',
      title: 'Whose row, writing',
      description: 'Test probe; it declares no access, so it is a write.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}).catchall(z.unknown()),
      output: seen,
      surfaces: { http: { method: 'get', path: '/api/probe/write' } },
      invoke: async (_deps, _input, context) => ({
        caller: context.caller ?? null,
        author: context.roomAuthor?.(),
      }),
    }),
    defineCapability({
      id: 'probe.swallow',
      title: 'Swallows the refusal',
      description: 'Test probe that catches the refusal and carries on.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}).catchall(z.unknown()),
      output: seen,
      surfaces: { http: { method: 'get', path: '/api/probe/swallow' } },
      invoke: async (_deps, _input, context) => {
        try {
          return { author: context.roomAuthor?.() };
        } catch {
          return { author: 'somebody else' };
        }
      },
    }),
    defineCapability({
      id: 'probe.never_asks',
      title: 'Never asks',
      description: 'Test probe that reads no author.',
      tier: 'observe',
      area: null,
      areaNote: 'a test probe',
      input: z.object({}).catchall(z.unknown()),
      output: seen,
      surfaces: { http: { method: 'get', path: '/api/probe/never' } },
      invoke: async () => 'ok',
    }),
  ],
};

const setAccountName = vi.fn();
/** The moved doors and the probes, on their REST paths and on `/invoke`. */
function groups() {
  const domains = [profileDoorDomain, readStateDoorDomain, probeDomain];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    profileDoorDeps: install.profileDeps({ setAccountName }),
    readStateDoorDeps: install.readStateDeps(),
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((domain) => domain.capabilities),
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
}
const install = roomAuthorInstall(groups);

/** A status, and the problem code when the answer is a refusal. */
type Answer = readonly [number, string?];

const P = [401, 'person_session_required'] as const;
const U = [401, 'agent_identity_unverified'] as const;
const OP = [403, 'operator_only'] as const;

/** What each moved route answered each caller kind as a hand route. */
const PARITY: ReadonlyArray<
  readonly [string, 'patch' | 'delete' | 'post' | 'put', string, object | undefined, Answer[]]
> = [
  // person on, person off, verified agent, unverified token, program key, Wi-Fi
  ['the name', 'patch', '/api/profile', { displayName: 'Sam Ortiz' }, [[200], P, OP, U, P, [200]]],
  ['the photo', 'delete', '/api/profile/avatar', undefined, [[204], P, OP, U, P, [204]]],
  ['claiming', 'post', '/api/profile/identities/EXT', undefined, [[204], P, OP, U, P, [204]]],
  ['releasing', 'delete', '/api/profile/identities/EXT', undefined, [[204], P, OP, U, P, [204]]],
  [
    'a read cursor',
    'put',
    '/api/read-cursors/session/s-1',
    { lastReadSeq: 1 },
    [[200], [200], [403, 'person_only'], U, [200], [200]],
  ],
];

describe('the five room-author routes keep their hand routes’ answers', () => {
  describe.each(PARITY)('%s (%s %s)', (_name, method, url, body, answers) => {
    it.each(CALLER_KINDS.map((kind, index) => [kind, answers[index]!] as const))(
      'answers %s as before',
      async (kind, [status, code]) => {
        const req = install.as(kind, method, url.replace('EXT', install.externalAuthorId()));
        const res = await (body ? req.send(body) : req);
        expect(res.status).toBe(status);
        if (code) expect(res.body.code).toBe(code);
      }
    );
  });
});

describe('an agent whose access was turned off', () => {
  // Changed on purpose, as on the Wi-Fi batch's doors (#4745): the mount's gate refuses a
  // revoked token before any handler runs. The hand routes answered it 401
  // `agent_identity_unverified`.
  it.each(PARITY.map(([name, method, url, body]) => [name, method, url, body] as const))(
    '%s is refused by the gate',
    async (_name, method, url, body) => {
      const req = install.asRevokedAgent(method, url.replace('EXT', install.externalAuthorId()));
      const res = await (body ? req.send(body) : req);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
    }
  );
});

describe('the room author agrees with context.caller', () => {
  /** Who each kind is, as `context.caller` and as the author, on a read. */
  const READ_ROWS: ReadonlyArray<readonly [CallerKind, string | undefined, string | undefined]> = [
    ['person, login on', 'person', 'human'],
    ['person, login off', 'person', 'human'],
    ['verified agent', 'agent', 'agent'],
    ['unverified token', undefined, undefined],
    ['program key', 'program', 'human'],
    ['Wi-Fi', 'person', 'human'],
  ];

  it.each(READ_ROWS)('%s: the same party, or a refusal', async (kind, callerKind, authorKind) => {
    const res = await install.as(kind, 'get', '/api/probe/read');
    if (authorKind === undefined) {
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('agent_identity_unverified');
      return;
    }
    expect(res.status).toBe(200);
    const { caller, author } = res.body;
    expect(caller.kind).toBe(callerKind);
    expect(author.kind).toBe(authorKind);
    if (author.kind === 'human') {
      // A person or their key: the owner's account, and the owner's author row.
      expect(caller.accountId).toBe(install.ownerId());
      expect(install.authors().isOwner(author.id, install.ownerId())).toBe(true);
    } else {
      expect(caller.agentId).toBe('ULID_ANA');
      expect(install.authors().getById(author.id)?.kind).toBe('agent');
    }
    // Who-data only.
    expect(Object.keys(author).sort()).toEqual(['id', 'kind']);
  });

  describe('where context.caller names nobody', () => {
    it('allows the verified agent’s own author: its token verified, only the folder lookup failed', async () => {
      const res = await install.asUnregisteredAgent('get', '/api/probe/read');
      expect(res.status).toBe(200);
      expect(res.body.caller).toBeNull();
      expect(res.body.author.kind).toBe('agent');
      expect(install.authors().isOwner(res.body.author.id, install.ownerId())).toBe(false);
    });

    it('allows the person at this computer under the last rung, at the declared access', async () => {
      // A read by a write method: the person rule names nobody, the ladder reads as the owner.
      const res = await install.as('person, login off', 'put', '/api/probe/read');
      expect(res.status).toBe(200);
      expect(res.body.caller).toBeNull();
      expect(install.authors().isOwner(res.body.author.id, install.ownerId())).toBe(true);
    });

    /** A key on the request, as the gate verified it. */
    const key = (legacy: boolean) =>
      ({
        userId: install.ownerId(),
        credential: 'api-key',
        credentialId: 'k',
        ...(legacy ? { legacyMcpKey: true } : {}),
      }) as never;
    const APPROVAL = { 'x-dorkos-approval': 'any' };
    const AGENT = { 'x-dorkos-agent': 'does-not-verify' };

    // Every request whose facts make context.caller name nobody, other than the two allowed
    // cases, gets no author (`callerOfRequest` names the caller from the same facts).
    it.each([
      ['no credential', () => facts({ headers: { ...PERSON_REQUEST.headers, ...APPROVAL } })],
      [
        'a key',
        () => facts({ headers: { ...PERSON_REQUEST.headers, ...APPROVAL }, user: key(false) }),
      ],
      [
        'a shared key',
        () => facts({ headers: { ...PERSON_REQUEST.headers, ...APPROVAL }, user: key(true) }),
      ],
      [
        'a signed-in account',
        () =>
          facts({
            headers: { ...PERSON_REQUEST.headers, ...APPROVAL },
            user: { userId: install.ownerId(), credential: 'cookie' },
          } as never),
      ],
      [
        'Wi-Fi, signed out',
        () =>
          facts({ ingress: 'wifi', headers: { ...PERSON_REQUEST.headers, ...APPROVAL } } as never),
      ],
      ['Wi-Fi', () => facts({ ingress: 'wifi' } as never)],
      ['a tunnel', () => facts({ ingress: 'own-tunnel' } as never)],
      [
        'a key with no record id',
        () => facts({ user: { userId: install.ownerId(), credential: 'api-key' } } as never),
      ],
      [
        'a token that does not verify',
        () => facts({ headers: { ...PERSON_REQUEST.headers, ...APPROVAL, ...AGENT } }),
        'AGENT_IDENTITY_UNVERIFIED',
      ],
    ] as const)(
      'no named caller gives no author unless agent-verified or local: %s',
      (_name, request, code: string = 'UNIDENTIFIED_CALLER') => {
        configManager.set('auth', { enabled: false });
        const f = request();
        const caller = callerOfRequest(f);
        expect(caller, 'context.caller names a party, so this row tests nothing').toBeUndefined();
        const pass = roomAuthorPassFor(f, 'read', caller);
        expect(() => roomAuthorContext({ roomAuthorPass: pass }).roomAuthor!()).toThrow(
          expect.objectContaining({ code })
        );
      }
    );

    it('gives no author at this computer once login is on and an owner exists', () => {
      configManager.set('auth', { enabled: true });
      try {
        const pass = roomAuthorPassFor(PERSON_REQUEST, 'read', undefined);
        expect(() => roomAuthorContext({ roomAuthorPass: pass }).roomAuthor!()).toThrow(
          expect.objectContaining({ code: 'UNIDENTIFIED_CALLER' })
        );
      } finally {
        configManager.set('auth', { enabled: false });
      }
    });
  });

  /** What each refused caller hears: the gate, the ladder's own refusal, or no author. */
  const expectedCode = (url: string, kind: string) => {
    if (kind.startsWith('login on')) return 'AUTH_REQUIRED';
    if (kind.includes('does not verify')) return 'agent_identity_unverified';
    if (url.startsWith('/api/read-cursors') || kind.endsWith('on Wi-Fi')) return 'unauthenticated';
    return 'person_session_required';
  };

  describe.each(PARITY.map(([name, method, url, body]) => [name, method, url, body] as const))(
    'no named caller gives no author unless agent-verified or local, on %s',
    (_name, method, url, body) => {
      const go = async (req: ReturnType<typeof install.as>) => (body ? req.send(body) : req);
      const path = () => url.replace('EXT', install.externalAuthorId());
      it.each([
        ['a peer', () => install.asSharedKey(method, path())],
        [
          'an unnamed caller with a shared key',
          () => install.asSharedKey(method, path()).set(APPROVAL_HEADER, 'any'),
        ],
        [
          'an unnamed caller with a key',
          () => install.as('program key', method, path()).set(APPROVAL_HEADER, 'any'),
        ],
        [
          'an unnamed caller with no credential',
          () => install.as('person, login off', method, path()).set(APPROVAL_HEADER, 'any'),
        ],
        [
          'an unnamed caller on Wi-Fi',
          () => install.as('Wi-Fi', method, path()).set(APPROVAL_HEADER, 'any'),
        ],
        [
          'an unnamed caller with a token that does not verify',
          () => install.as('unverified token', method, path()).set(APPROVAL_HEADER, 'any'),
        ],
        ['login on with an owner and no session', () => install.asNoSessionLoginOn(method, path())],
      ] as const)('gives %s no author, 401', async (_kind, request) => {
        const res = await go(request());
        expect(res.status).toBe(401);
        expect(res.body.code).toBe(expectedCode(url, _kind));
      });
    }
  );

  it.each([
    ['an agent’s row, while the caller is a person', ANA_FACTS, PERSON_REQUEST],
    ['the owner’s row, while the caller is an agent', PERSON_REQUEST, ANA_FACTS],
  ] as const)('refuses %s', (_name, authorFacts, callerFacts) => {
    const pass = roomAuthorPassFor(authorFacts, 'read', callerOf(callerFacts));
    expect(() => roomAuthorContext({ roomAuthorPass: pass }).roomAuthor!()).toThrow(
      expect.objectContaining({ code: 'UNIDENTIFIED_CALLER' })
    );
  });

  it.each([
    ['person, login off', P],
    ['program key', P],
  ] as const)('%s writing: the author refuses rather than name the owner', async (kind, [s, c]) => {
    const res = await install.as(kind, 'get', '/api/probe/write');
    expect(res.status).toBe(s);
    expect(res.body.code).toBe(c);
  });
});

describe('the room author on other doors', () => {
  it('is absent on /invoke, so the profile door refuses and writes nothing', async () => {
    setAccountName.mockClear();
    const res = await install
      .as('person, login on', 'post', '/api/capabilities/profile.update/invoke')
      .send({ displayName: 'Sam Ortiz' });
    expect(res.status).toBe(501);
    expect(res.body.code).toBe('not_supported');
    expect(setAccountName).not.toHaveBeenCalled();
    const probe = await install.as(
      'person, login on',
      'post',
      '/api/capabilities/probe.whose_read/invoke'
    );
    expect(probe.body.author).toBe('absent');
  });
});

describe('a refusal the handler catches', () => {
  it.each([
    ['person, login off', P],
    ['unverified token', U],
  ] as const)('%s: still the room routes’ answer', async (kind, [status, code]) => {
    const res = await install.as(kind, 'get', '/api/probe/swallow');
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
    expect(res.body.author).toBeUndefined();
  });
});

describe('worked out only when asked', () => {
  it('never runs the ladder for a capability that does not ask, and once for one that asks twice', async () => {
    const ladder = vi.spyOn(memberDirectory(), 'resolveMember');
    try {
      expect((await install.as('person, login off', 'get', '/api/probe/never')).status).toBe(200);
      expect(ladder).not.toHaveBeenCalled();
      expect((await install.as('person, login off', 'get', '/api/probe/read')).status).toBe(200);
      expect(ladder).toHaveBeenCalledOnce();
    } finally {
      ladder.mockRestore();
    }
  });
});

describe('a fault while working out the author', () => {
  it('answers 500, logged, never in a room refusal’s words', async () => {
    const ladder = vi.spyOn(memberDirectory(), 'resolveMember').mockImplementation(() => {
      throw new Error('the member store is unreadable');
    });
    const logged = vi.spyOn(logger, 'error');
    try {
      const res = await install.as('person, login on', 'get', '/api/probe/swallow');
      expect(res.status).toBe(500);
      expect(res.body.code).toBe('internal_error');
      expect(JSON.stringify(res.body)).not.toContain('unreadable');
      expect(logged).toHaveBeenCalledWith(
        '[capabilities] the room author could not be worked out',
        expect.anything()
      );
    } finally {
      ladder.mockRestore();
      logged.mockRestore();
    }
  });
});
