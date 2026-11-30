/**
 * The relay tools an agent still has after the send, inbox and endpoint tools
 * retired (spec `spin-off-chats` §7): endpoint listing, and the sender identity
 * `relay_notify_user` resolves its bindings from.
 */
import { describe, it, expect, vi } from 'vitest';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import {
  createRelayListEndpointsHandler,
  senderIdentityOf,
  type SenderIdentity,
} from '../relay-message-tools.js';

function makeMockDeps(relayOverrides?: Record<string, unknown>): AgentToolDeps {
  return {
    transcriptReader: {} as AgentToolDeps['transcriptReader'],
    defaultCwd: '/test',
    dorkHome: '/tmp/dorkos-test-home',
    relayCore:
      relayOverrides === undefined
        ? undefined
        : ({
            listEndpoints: vi.fn().mockReturnValue([
              {
                subject: 'relay.agent.a',
                hash: 'h1',
                maildirPath: '/tmp/a',
                registeredAt: new Date().toISOString(),
              },
            ]),
            getDispatchInboxTtlMs: vi.fn().mockReturnValue(30 * 60 * 1000),
            ...relayOverrides,
          } as unknown as AgentToolDeps['relayCore']),
  };
}

describe('relay_list_endpoints with type metadata', () => {
  it('returns correct type for dispatch, query, persistent, and agent endpoints', async () => {
    const mockEndpoints = [
      {
        subject: 'relay.inbox.dispatch.abc',
        hash: 'h1',
        maildirPath: '/tmp/a',
        registeredAt: new Date().toISOString(),
      },
      {
        subject: 'relay.inbox.query.def',
        hash: 'h2',
        maildirPath: '/tmp/b',
        registeredAt: new Date().toISOString(),
      },
      {
        subject: 'relay.inbox.myagent',
        hash: 'h3',
        maildirPath: '/tmp/c',
        registeredAt: new Date().toISOString(),
      },
      {
        subject: 'relay.agent.lifeOS',
        hash: 'h4',
        maildirPath: '/tmp/d',
        registeredAt: new Date().toISOString(),
      },
      {
        subject: 'relay.human.console.x',
        hash: 'h5',
        maildirPath: '/tmp/e',
        registeredAt: new Date().toISOString(),
      },
    ];
    const mockRelay = {
      listEndpoints: vi.fn().mockReturnValue(mockEndpoints),
      getDispatchInboxTtlMs: vi.fn().mockReturnValue(30 * 60 * 1000),
    };
    const handler = createRelayListEndpointsHandler({
      relayCore: mockRelay as never,
    } as unknown as AgentToolDeps);
    const result = await handler();
    const parsed = JSON.parse(result.content[0].text);
    const bySubject = Object.fromEntries(
      parsed.endpoints.map((e: { subject: string; type: string }) => [e.subject, e.type])
    );
    expect(bySubject['relay.inbox.dispatch.abc']).toBe('dispatch');
    expect(bySubject['relay.inbox.query.def']).toBe('query');
    expect(bySubject['relay.inbox.myagent']).toBe('persistent');
    expect(bySubject['relay.agent.lifeOS']).toBe('agent');
    expect(bySubject['relay.human.console.x']).toBe('unknown');
  });

  it('returns expiresAt ISO string for dispatch endpoints and null for others', async () => {
    const registeredAt = new Date('2026-03-05T10:00:00.000Z').toISOString();
    const ttlMs = 30 * 60 * 1000;
    const mockEndpoints = [
      { subject: 'relay.inbox.dispatch.abc', hash: 'h1', maildirPath: '/tmp/a', registeredAt },
      { subject: 'relay.inbox.query.def', hash: 'h2', maildirPath: '/tmp/b', registeredAt },
    ];
    const mockRelay = {
      listEndpoints: vi.fn().mockReturnValue(mockEndpoints),
      getDispatchInboxTtlMs: vi.fn().mockReturnValue(ttlMs),
    };
    const handler = createRelayListEndpointsHandler({
      relayCore: mockRelay as never,
    } as unknown as AgentToolDeps);
    const result = await handler();
    const parsed = JSON.parse(result.content[0].text);
    const dispatch = parsed.endpoints.find(
      (e: { subject: string }) => e.subject === 'relay.inbox.dispatch.abc'
    );
    const query = parsed.endpoints.find(
      (e: { subject: string }) => e.subject === 'relay.inbox.query.def'
    );
    // Dispatch: expiresAt = registeredAt + 30min
    expect(dispatch.expiresAt).toBe(
      new Date(new Date(registeredAt).getTime() + ttlMs).toISOString()
    );
    expect(query.expiresAt).toBeNull();
  });
});

describe('senderIdentityOf', () => {
  // The registry-backed behavior is proven against a real MeshCore + RelayCore in
  // packages/mesh/src/__tests__/identity-access.integration.test.ts. Here: the subject
  // comes from `getSubjectByPath()`, never the namespace-stripped `getByPath()`.
  it('delegates to meshCore.getSubjectByPath, never the namespace-stripped getByPath', () => {
    const getSubjectByPath = vi
      .fn()
      .mockReturnValue({ subject: 'relay.agent.team.a1', agentId: 'a1' });
    const getByPath = vi.fn().mockReturnValue({ id: 'a1', name: 'my-agent' });
    const deps = {
      meshCore: { getSubjectByPath, getByPath } as unknown as AgentToolDeps['meshCore'],
    } as AgentToolDeps;

    const identity = senderIdentityOf(deps, '/projects/my-agent', '/projects/my-agent');

    expect(getSubjectByPath).toHaveBeenCalledWith('/projects/my-agent');
    expect(getByPath).not.toHaveBeenCalled();
    expect(identity).toEqual({ subject: 'relay.agent.team.a1', agentId: 'a1' });
  });

  it('falls back to a non-agent session identity when the home has no registered agent', () => {
    const deps = {
      meshCore: {
        getSubjectByPath: vi.fn().mockReturnValue(undefined),
      } as unknown as AgentToolDeps['meshCore'],
    } as AgentToolDeps;

    const identity = senderIdentityOf(deps, '/tmp/scratch', '/tmp/scratch');
    // The folder's leaf name plus a short hash of the full path (DOR-514).
    expect(identity.subject).toBe('relay.session.scratch-e549f2e8');
    expect(identity.agentId).toBeUndefined();
  });

  it('gives two projects that share a leaf directory name distinct identities (DOR-514)', () => {
    // A bare leaf name once made `/a/project` and `/b/project` one identity.
    const deps = {
      meshCore: {
        getSubjectByPath: vi.fn().mockReturnValue(undefined),
      } as unknown as AgentToolDeps['meshCore'],
    } as AgentToolDeps;

    const a = senderIdentityOf(deps, '/a/project', '/a/project');
    const b = senderIdentityOf(deps, '/b/project', '/b/project');

    expect(a.subject).not.toBe(b.subject);
    expect(a.subject.startsWith('relay.session.project-')).toBe(true);
    expect(b.subject.startsWith('relay.session.project-')).toBe(true);
  });

  it('uses the external principal when there is no session (undefined cwd)', () => {
    const identity = senderIdentityOf({} as AgentToolDeps, undefined, undefined);
    expect(identity.subject).toBe('relay.external.mcp');
    expect(identity.agentId).toBeUndefined();
  });
});

/** A second agent, whose ownership must never be listed. */
const OTHER: SenderIdentity = { subject: 'relay.agent.other', agentId: 'other' };
describe('relay_list_endpoints does not hand out owners', () => {
  it('omits owner from every listed endpoint', async () => {
    const deps = makeMockDeps({
      listEndpoints: vi.fn().mockReturnValue([
        {
          subject: 'relay.inbox.dispatch.theirs',
          hash: 'relay.inbox.dispatch.theirs',
          maildirPath: '/tmp/x',
          registeredAt: new Date().toISOString(),
          owner: OTHER.subject,
        },
      ]),
    });
    const result = await createRelayListEndpointsHandler(deps)();
    const data = JSON.parse(result.content[0].text) as {
      endpoints: Array<Record<string, unknown>>;
    };
    expect(data.endpoints).toHaveLength(1);
    expect(data.endpoints[0]).not.toHaveProperty('owner');
    expect(data.endpoints[0].subject).toBe('relay.inbox.dispatch.theirs');
  });
});
