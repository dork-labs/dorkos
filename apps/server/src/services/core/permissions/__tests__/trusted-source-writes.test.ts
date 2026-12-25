/**
 * Writes to the owner's trusted sources (spec `fewer-asks` §7.2): each add and remove is one
 * permission-history line with an Undo and one audit row; a place already listed writes nothing;
 * the Undo of a removal puts the same entry back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PermissionChangedMetadata, TrustedSource } from '@dorkos/shared/permissions';
import { seedTrustedSources } from '../../config-migrations/v0-147-onward.js';
import type { RecordAuditInput } from '../../../record/audit/audit-trail.js';
import { serviceOwnedPermissionFields } from '../index.js';
import { personWriter } from '../permission-history.js';
import {
  addTrustedSource,
  configTrustedSourceStore,
  listTrustedSources,
  removeTrustedSource,
  setTrustedSourceWrites,
} from '../trusted-source-writes.js';
import {
  listMcpTrustCandidates,
  mcpEndpointLine,
  setMcpCandidateSources,
} from '../mcp-trust/trusted-mcp-candidates.js';
import { mcpEndpointOf } from '../../../runtimes/shared/mcp-endpoints/mcp-endpoint-capture.js';
import { createPermissionWorld } from './permission-fixtures.js';

const LOCAL = personWriter('local-trust');

/** A config's `permissions` section, read and written like `configManager`. */
function configStore(trustedSources?: unknown[]) {
  const store = {
    permissions: { preset: 'trusted', ...(trustedSources ? { trustedSources } : {}) } as Record<
      string,
      unknown
    >,
    get: (_key: 'permissions') => store.permissions,
    set: (_key: 'permissions', value: never) => {
      store.permissions = value;
    },
  };
  return store;
}

let world: ReturnType<typeof createPermissionWorld>;
let config: ReturnType<typeof configStore>;
let audits: RecordAuditInput[];

beforeEach(() => {
  world = createPermissionWorld();
  config = configStore();
  audits = [];
  setTrustedSourceWrites({
    store: configTrustedSourceStore(config),
    activity: world.activity,
    audit: (input) => audits.push(input),
  });
});
afterEach(() => setTrustedSourceWrites(undefined));

const HOST = { kind: 'host', host: 'docs.example.com' } as const;

describe('adding and removing', () => {
  it('starts empty, adds one entry with one history line and one audit row', async () => {
    expect(listTrustedSources()).toEqual([]);
    const result = await addTrustedSource(HOST, LOCAL);

    const [entry] = result.trustedSources;
    expect(entry).toMatchObject({ ...HOST, id: expect.stringMatching(/^ts_/) });
    expect(config.permissions.preset).toBe('trusted');
    expect(world.events).toHaveLength(1);
    expect(world.events[0]!.summary).toBe('docs.example.com: Trusted');
    expect((world.events[0]!.metadata as unknown as PermissionChangedMetadata).changes).toEqual([
      {
        target: { kind: 'default' },
        key: { kind: 'trusted-source', entry },
        before: null,
        after: 'trusted',
      },
    ]);
    expect(audits).toEqual([
      expect.objectContaining({
        action: 'permissions.trusted_source_added',
        target: { type: 'trusted-source', id: entry!.id },
      }),
    ]);
  });

  it('answers a place already listed as it is, recording nothing', async () => {
    await addTrustedSource(HOST, LOCAL);
    const again = await addTrustedSource(HOST, LOCAL);
    expect(again.changes).toEqual([]);
    expect(again.trustedSources).toHaveLength(1);
    expect(world.events).toHaveLength(1);
    expect(audits).toHaveLength(1);
  });

  it('removes by id with its own line and row, and refuses an id it does not hold', async () => {
    const { trustedSources } = await addTrustedSource(HOST, LOCAL);
    const removed = await removeTrustedSource(trustedSources[0]!.id, LOCAL);
    expect(removed.trustedSources).toEqual([]);
    expect(world.events[1]!.summary).toBe('docs.example.com: Not trusted');
    expect(audits[1]).toMatchObject({ action: 'permissions.trusted_source_removed' });
    await expect(removeTrustedSource('ts_doesnotexist', LOCAL)).rejects.toMatchObject({
      code: 'UNKNOWN_TRUSTED_SOURCE',
    });
  });

  it('never writes a local path into the audit row or the history', async () => {
    const { trustedSources } = await addTrustedSource(
      { kind: 'local-path', path: '/Users/someone/team-notes' },
      LOCAL
    );
    expect(JSON.stringify(audits)).not.toContain('/Users/someone');
    expect(audits[0]!.change).toEqual([
      {
        field: 'trustedSource',
        before: null,
        after: { id: trustedSources[0]!.id, kind: 'local-path' },
      },
    ]);
    expect(world.events[0]!.summary).toBe('The team-notes folder: Trusted');
  });

  it('refuses an MCP server named alone, or with an endpoint the caller typed', async () => {
    for (const typed of [
      { kind: 'mcp-server', server: 'notes' },
      { kind: 'mcp-server', server: 'notes', endpoint: 'a'.repeat(64) },
      { kind: 'mcp-server', candidate: 'mcpc_000000000000000000000000' },
    ]) {
      await expect(addTrustedSource(typed as never, LOCAL)).rejects.toMatchObject({
        code: 'MCP_SERVER_UNBOUND',
      });
    }
    expect(world.events).toEqual([]);
    expect(config.permissions.trustedSources).toBeUndefined();
  });

  it('adds an MCP server by its candidate, bound to the endpoint the server computed', async () => {
    setMcpCandidateSources({
      endpointOf: mcpEndpointOf,
      recent: () => [],
      globalServers: () => [],
      agentServers: () => [
        {
          cwd: '/agents/test-bot',
          servers: {
            notes: {
              transport: 'http',
              url: 'https://user:pw@Notes.Example.com/mcp?token=fake-query-secret',
            },
          },
        },
      ],
    });
    try {
      const [candidate] = listMcpTrustCandidates();
      const { trustedSources, eventId } = await addTrustedSource(
        { kind: 'mcp-server', candidate: candidate!.id },
        LOCAL
      );
      expect(trustedSources).toEqual([
        expect.objectContaining({
          kind: 'mcp-server',
          server: 'notes',
          endpoint: candidate!.fingerprint,
          // The row's line still reads as an address, with the query's value hidden.
          endpointLabel: expect.stringMatching(/^https:\/\/notes\.example\.com\/mcp\?token=…$/i),
        }),
      ]);
      expect(JSON.stringify(trustedSources)).not.toContain('fake-query-secret');
      expect(eventId).toBe(world.events[0]!.id);
      // The audit row names the server, never its address.
      expect(JSON.stringify(audits)).not.toContain('example.com');
      expect(world.events[0]!.summary).toBe('notes server: Trusted');
    } finally {
      setMcpCandidateSources(undefined);
    }
  });

  it('words a command’s line by its own name, each argument apart, hidden values still hidden', () => {
    expect(
      mcpEndpointLine({
        transport: 'stdio',
        command: '/Users/test/.local/bin/notes-mcp',
        args: ['--api-key', '…', '--title', 'Team notes'],
        cwd: '/Users/test/agents/wren',
        envNames: ['NOTES_TOKEN'],
      })
    ).toBe('notes-mcp --api-key … --title "Team notes" (in wren)');
  });

  it('refuses a host path that could never match', async () => {
    await expect(
      addTrustedSource({ kind: 'host', host: 'docs.example.com', path: 'acme' }, LOCAL)
    ).rejects.toMatchObject({ code: 'TRUSTED_SOURCE_NEVER_MATCHES' });
    expect(world.events).toEqual([]);
  });

  it("narrows an account only to the one place its app's reads can prove, held to its real app", async () => {
    setTrustedSourceWrites({
      store: configTrustedSourceStore(config),
      activity: world.activity,
      connectionToolkit: (id) => ({ 'conn-github': 'github', 'conn-mail': 'gmail' })[id],
    });
    const repo = (toolkit: string, kind: string, value: string, connectionId = 'conn-github') =>
      addTrustedSource(
        { kind: 'connection', connectionId, toolkit, scope: { kind, value } } as never,
        LOCAL
      );
    const { trustedSources } = await repo('github', 'repo', ' Acme/Garden ');
    expect(trustedSources[0]).toMatchObject({ scope: { kind: 'repo', value: 'acme/garden' } });
    for (const refused of [
      repo('github', 'team', 'acme/garden'),
      repo('github', 'repo', 'not a repo'),
      // The caller names GitHub for an account the store says is mail.
      repo('github', 'repo', 'acme/shed', 'conn-mail'),
      repo('gmail', 'folder', 'Inbox', 'conn-mail'),
    ]) {
      await expect(refused).rejects.toMatchObject({ code: 'TRUSTED_SOURCE_BAD_SCOPE' });
    }
    expect(listTrustedSources()).toHaveLength(1);
  });

  it('drops a stored entry that no longer fits its shape from what it answers', async () => {
    config = configStore([{ kind: 'author', name: 'x' }]);
    setTrustedSourceWrites({ store: configTrustedSourceStore(config), activity: world.activity });
    expect(listTrustedSources()).toEqual([]);
    await addTrustedSource(HOST, LOCAL);
    expect(config.permissions.trustedSources).toHaveLength(1);
  });
});

describe('Undo', () => {
  it('takes an added source off, and the Undo of that Undo puts the same entry back', async () => {
    const { trustedSources } = await addTrustedSource(HOST, LOCAL);
    const entry = trustedSources[0] as TrustedSource;

    const undone = await world.service.undo(world.events[0]!.id, {}, LOCAL);
    expect(listTrustedSources()).toEqual([]);
    expect(undone.changes).toEqual([expect.objectContaining({ before: 'trusted', after: null })]);
    expect(world.events[1]!.summary).toBe('Undo: docs.example.com: Not trusted');

    await world.service.undo(world.events[1]!.id, {}, LOCAL);
    expect(listTrustedSources()).toEqual([entry]);
    expect(audits.map((row) => row.action)).toEqual([
      'permissions.trusted_source_added',
      'permissions.trusted_source_removed',
      'permissions.trusted_source_added',
    ]);
  });

  it('asks before putting back a removal when the place was added again since', async () => {
    const first = await addTrustedSource(HOST, LOCAL);
    await removeTrustedSource(first.trustedSources[0]!.id, LOCAL);
    await addTrustedSource(HOST, LOCAL);

    const result = await world.service.undo(world.events[1]!.id, { force: true }, LOCAL);
    expect(result.changes).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ reason: 'changed-since' })]);
    expect(listTrustedSources()).toHaveLength(1);
  });
});

describe("the permission service's own writes", () => {
  it('never carry the list, so a write built from an older read cannot put a source back', () => {
    const stale = {
      preset: 'careful',
      trustedSources: [{ kind: 'host', host: 'docs.example.com' }],
    };
    expect(serviceOwnedPermissionFields(stale)).toEqual({ preset: 'careful' });
  });
});

describe('the 0.159.0 migration', () => {
  it('adds an empty list to a stored section, and keeps one already there', () => {
    const values: Record<string, unknown> = { permissions: { preset: 'careful' } };
    const store = {
      get: (key: string) => values[key],
      set: (key: string, value: unknown) => {
        values[key] = value;
      },
    };
    seedTrustedSources(store);
    expect(values.permissions).toEqual({ preset: 'careful', trustedSources: [] });
    const kept = [{ kind: 'host', host: 'docs.example.com' }];
    values.permissions = { preset: 'careful', trustedSources: kept };
    seedTrustedSources(store);
    expect((values.permissions as { trustedSources: unknown }).trustedSources).toBe(kept);
    values.permissions = 'broken';
    seedTrustedSources(store);
    expect(values.permissions).toBe('broken');
  });
});
