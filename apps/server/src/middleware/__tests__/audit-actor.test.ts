/**
 * Who a request is recorded as in the audit log (spec `audit-trail` PR2): the
 * agent its token names, the program its key names (spec `send-to-an-agent`
 * §8.4), the account its cookie proves, a peer credential by its own name, or
 * the owner when login is off. The agent question comes first, because an
 * agent may hold one of the person's API keys.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const role = vi.hoisted(() => ({ value: 'computer' as 'computer' | 'hub' | 'agent-computer' }));
vi.mock('../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));
import { createTestDb } from '@dorkos/test-utils/db';
import { apikey } from '@dorkos/db';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { auditActorForRequest } from '../audit-actor.js';

const AGENT = { agentPath: '/projects/scout', displayName: 'Scout', createdAt: '2026-10-07' };

function request(path: string, headers: Record<string, string> = {}) {
  return { path, headers };
}

/**
 * The scope for a request, reading what the gates set through getters, as the
 * chain hands it over: a gate that sets a field later is still seen.
 */
function actorFor(
  req: ReturnType<typeof request>,
  { locals }: { locals: Record<string, unknown> }
) {
  return auditActorForRequest({
    ...req,
    get user() {
      return locals.user as never;
    },
    get agentIdentity() {
      return locals.agentIdentity as never;
    },
    get mcpPeer() {
      return locals.mcpPeer as never;
    },
  });
}

describe('auditActorForRequest', () => {
  let owner: { id: string; name: string } | null;
  let ownerReads: number;

  beforeEach(() => {
    role.value = 'computer';
    owner = null;
    ownerReads = 0;
    const db = createTestDb();
    const now = new Date('2026-11-28T00:00:00.000Z');
    db.insert(apikey)
      .values([
        {
          id: 'key-123',
          referenceId: 'u1',
          name: 'Nightly report',
          key: 'h1',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'key-456',
          referenceId: 'u1',
          name: null,
          start: 'dk_ab',
          key: 'h2',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .run();
    initAuditTrail({
      log: new AuditLog(db),
      accounts: new AccountIds({
        db,
        installId: 'inst-1',
        readOwnerAccount: () => {
          ownerReads += 1;
          return owner;
        },
      }),
    });
  });

  it('reads nothing until something asks who acted, then remembers', () => {
    const scope = actorFor(request('/api/config'), { locals: {} });
    expect(ownerReads).toBe(0);
    expect(scope!.actor.accountId).toBe('install:inst-1');
    void scope!.actor;
    void scope!.credential;
    expect(ownerReads).toBe(1);
  });

  it('sees an identity a later gate set, because it resolves on first use', () => {
    const locals: Record<string, unknown> = {};
    const scope = actorFor(request('/mcp'), { locals });
    owner = { id: 'u1', name: 'Dorian' };
    locals.user = { userId: 'u1', credential: 'api-key', credentialId: 'key-123' };
    expect(scope).toMatchObject({
      actor: { accountId: 'u1', kind: 'program', programId: 'key-123' },
      credential: { kind: 'api-key' },
    });
  });

  it('names the agent-token, cookie and local-token credentials, by reference', () => {
    const agent = actorFor(request('/api/x', { 'x-dorkos-agent': 'tok-123' }), {
      locals: { agentIdentity: AGENT },
    });
    expect(agent!.credential).toMatchObject({ kind: 'agent-token' });
    expect(JSON.stringify(agent!.credential)).not.toContain('tok-123');

    owner = { id: 'u1', name: 'Dorian' };
    const cookie = actorFor(request('/api/x'), {
      locals: { user: { userId: 'u1', credential: 'cookie' } },
    });
    expect(cookie!.credential).toMatchObject({ kind: 'cookie' });

    const local = actorFor(request('/mcp'), { locals: { mcpPeer: 'local-token' } });
    expect(local).toMatchObject({
      actor: { accountId: 'peer:local-token', kind: 'external', name: 'Local MCP token' },
      credential: { kind: 'mcp-local' },
    });
  });

  // P42, the audit half: each peer credential is a named `external`, never the owner.
  it.each([
    ['override-key', 'MCP override key'],
    ['local-token', 'Local MCP token'],
    ['legacy-key', 'Legacy MCP key'],
  ] as const)('names the %s peer for what it is, owner or not', (peer, name) => {
    for (const who of [null, { id: 'u1', name: 'Dorian' }]) {
      owner = who;
      const scope = actorFor(request('/mcp'), { locals: { mcpPeer: peer } });
      expect(scope!.actor).toEqual({ accountId: `peer:${peer}`, kind: 'external', name });
    }
  });

  it('names the seeded legacy MCP key as a peer, never as a program', () => {
    owner = { id: 'u1', name: 'Dorian' };
    const scope = actorFor(request('/mcp'), {
      locals: {
        user: {
          userId: 'u1',
          credential: 'api-key',
          credentialId: 'key-legacy',
          legacyMcpKey: true,
        },
      },
    });
    expect(scope!.actor).toEqual({
      accountId: 'peer:legacy-key',
      kind: 'external',
      name: 'Legacy MCP key',
    });
  });
  afterEach(() => resetAuditTrail());

  // DOR-2940: nobody signs in on an agent computer, so nothing there is a person.
  it('never names the owner or a person on an agent computer', () => {
    role.value = 'agent-computer';
    owner = { id: 'u1', name: 'Dorian' };
    const local = actorFor(request('/mcp'), { locals: { mcpPeer: 'local-token' } });
    expect(local).toMatchObject({
      actor: { accountId: 'system', kind: 'system', name: 'Local MCP token' },
      credential: { kind: 'mcp-local' },
    });
    const bare = actorFor(request('/api/health'), { locals: {} });
    expect(bare!.actor).toMatchObject({ accountId: 'system', kind: 'system' });
    const cookie = actorFor(request('/api/x'), {
      locals: { user: { userId: 'u1', credential: 'cookie' } },
    });
    expect(cookie!.actor.kind).toBe('system');
    const agent = actorFor(request('/api/x', { 'x-dorkos-agent': 't' }), {
      locals: { agentIdentity: AGENT },
    });
    expect(agent!.actor).toMatchObject({ kind: 'agent', name: 'Scout' });
    expect(ownerReads).toBe(0);
  });

  it('names the agent a resolved token names', () => {
    const scope = actorFor(request('/api/config', { 'x-dorkos-agent': 't' }), {
      locals: {
        agentIdentity: AGENT,
        user: { userId: 'u1', credential: 'api-key', credentialId: 'key-123' },
      },
    });
    expect(scope).toMatchObject({ actor: { kind: 'agent', name: 'Scout' }, surface: 'http' });
    expect(scope!.actor.accountId).toMatch(/^unregistered:/);
  });

  it('names an unresolved token as unidentified, never as the person', () => {
    const scope = actorFor(request('/mcp', { 'x-dorkos-agent': 'bogus' }), {
      locals: {},
    });
    expect(scope).toMatchObject({
      actor: { accountId: 'unidentified', kind: 'external' },
      surface: 'mcp',
    });
  });

  it('names the program an API key is, never its owner, with a hashed reference to the key', () => {
    owner = { id: 'u1', name: 'Dorian' };
    const scope = actorFor(request('/api/config'), {
      locals: { user: { userId: 'u1', credential: 'api-key', credentialId: 'key-123' } },
    });
    expect(scope).toMatchObject({
      actor: { accountId: 'u1', kind: 'program', name: 'Nightly report', programId: 'key-123' },
      surface: 'http',
      credential: { kind: 'api-key' },
    });
    expect(JSON.stringify(scope!.credential)).not.toContain('key-123');
  });

  it('names a program with no name by its first characters', () => {
    const scope = actorFor(request('/api/config'), {
      locals: { user: { userId: 'u1', credential: 'api-key', credentialId: 'key-456' } },
    });
    expect(scope!.actor).toEqual({
      accountId: 'u1',
      kind: 'program',
      name: 'Program dk_ab',
      programId: 'key-456',
    });
  });

  it('names a key with no record id as unidentified, never its owner', () => {
    owner = { id: 'u1', name: 'Dorian' };
    const scope = actorFor(request('/api/config'), {
      locals: { user: { userId: 'u1', credential: 'api-key' } },
    });
    expect(scope!.actor).toMatchObject({ accountId: 'unidentified', kind: 'external' });
    expect(scope!.credential).toBeUndefined();
  });

  it('names a signed-in person in the app', () => {
    owner = { id: 'u1', name: 'Dorian' };
    expect(
      actorFor(request('/api/config'), {
        locals: { user: { userId: 'u1', credential: 'cookie' } },
      })
    ).toMatchObject({ actor: { accountId: 'u1', kind: 'person' }, surface: 'app' });
  });

  it('names the owner, by install id, when login is off and nothing is presented', () => {
    expect(actorFor(request('/api/config'), { locals: {} })).toMatchObject({
      actor: { accountId: 'install:inst-1', kind: 'person', name: 'Owner' },
      surface: 'app',
    });
  });

  it('enters no scope when no audit trail is set up', () => {
    resetAuditTrail();
    expect(actorFor(request('/api/config'), { locals: {} })).toBeUndefined();
  });
});
