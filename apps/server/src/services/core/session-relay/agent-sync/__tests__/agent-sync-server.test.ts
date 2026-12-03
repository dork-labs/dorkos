/**
 * @vitest-environment node
 *
 * An agent computer's copies of its agents' facts (spec
 * `space-computer-contract` §5.5 and §7.3, W11) on a real data folder: a put
 * applied once by its version and written whole, a remove of an agent it never
 * held answered, the status list cut at 256 with its mark, folders named only
 * from a ULID, and the copy never read to decide anything.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentsSyncFactsPut } from '@dorkos/shared/wire/agents';
import { AgentSyncServer, SYNCED_COPIES_DIR } from '../agent-sync-server.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';

let home: string;
let server: AgentSyncServer;

/** A put for `agentId` at `version`. */
function put(version: number, agentId = AGENT, name = 'Scout'): AgentsSyncFactsPut {
  return {
    op: 'agents.sync',
    agentId,
    factsVersion: version,
    authorId: null,
    manifest: { id: agentId, name, runtime: 'claude-code' },
    files: [{ name: 'SOUL.md', text: 'Kind and brief.' }],
    packages: [],
  };
}

const copyPath = (agentId = AGENT) => path.join(home, SYNCED_COPIES_DIR, `${agentId}.json`);
const copyOf = (agentId = AGENT) =>
  JSON.parse(fs.readFileSync(copyPath(agentId), 'utf8')) as {
    factsVersion: number;
    put: AgentsSyncFactsPut;
  };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-agent-copies-'));
  server = new AgentSyncServer(() => home);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('AgentSyncServer', () => {
  it('keeps a put, chooses the folders under its own data folder, and makes them', async () => {
    const outcome = await server.apply(put(1));
    const agentRoot = path.join(home, 'agent-computer', 'agents', AGENT);
    expect(outcome).toEqual({
      ok: true,
      body: {
        agentId: AGENT,
        homePath: path.join(agentRoot, 'home'),
        deskPath: path.join(agentRoot, 'desk'),
      },
    });
    expect(fs.statSync(path.join(agentRoot, 'home')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(agentRoot, 'desk')).isDirectory()).toBe(true);
    expect(copyOf().factsVersion).toBe(1);
    expect(server.facts()).toEqual({ facts: [{ agentId: AGENT, version: 1 }], factsMore: false });
  });

  it('applies each version once: the same or a lower one writes nothing and answers the folders', async () => {
    const first = await server.apply(put(2));
    // Marked, so any write at all would show.
    fs.utimesSync(copyPath(), 1, 1);
    expect(await server.apply(put(2, AGENT, 'Changed'))).toEqual(first);
    expect(await server.apply(put(1, AGENT, 'Older'))).toEqual(first);
    expect(fs.statSync(copyPath()).mtimeMs).toBe(1000);
    expect(copyOf().put.manifest.name).toBe('Scout');
    await server.apply(put(3, AGENT, 'Newer'));
    expect(copyOf().put.manifest.name).toBe('Newer');
  });

  it('writes each copy whole, one request per agent at a time, with no temp file left', async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map((version) => server.apply(put(version))));
    expect(all.every((outcome) => outcome.ok)).toBe(true);
    expect(copyOf().factsVersion).toBe(5);
    expect(fs.readdirSync(path.join(home, SYNCED_COPIES_DIR))).toEqual([`${AGENT}.json`]);
    expect((fs.statSync(copyPath()).mode & 0o777).toString(8)).toBe('600');
  });

  it('applies one agent’s requests one at a time, so a slow older write never lands last', async () => {
    const slowFirst = new AgentSyncServer(
      () => home,
      async (file, text) => {
        const { factsVersion } = JSON.parse(text) as { factsVersion: number };
        await new Promise((resolve) => setTimeout(resolve, factsVersion === 1 ? 30 : 0));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
    );
    await Promise.all([slowFirst.apply(put(1)), slowFirst.apply(put(2))]);
    expect(copyOf().factsVersion).toBe(2);
    expect(slowFirst.facts().facts).toEqual([{ agentId: AGENT, version: 2 }]);
  });

  it('forgets the copy on remove, keeps the folders, and answers for an agent it never held', async () => {
    await server.apply(put(1));
    expect(await server.apply({ op: 'agents.sync', agentId: AGENT, remove: true })).toEqual({
      ok: true,
      body: { agentId: AGENT },
    });
    expect(fs.existsSync(copyPath())).toBe(false);
    expect(fs.existsSync(path.join(home, 'agent-computer', 'agents', AGENT, 'home'))).toBe(true);
    expect(server.facts().facts).toEqual([]);
    const stranger = '01KJXYKJYW4N8QGQ5W4GB6YA99';
    expect(await server.apply({ op: 'agents.sync', agentId: stranger, remove: true })).toEqual({
      ok: true,
      body: { agentId: stranger },
    });
  });

  it('reads back after a restart only the version each copy holds', async () => {
    await server.apply(put(4));
    const restarted = new AgentSyncServer(() => home);
    await restarted.load();
    expect(restarted.facts().facts).toEqual([{ agentId: AGENT, version: 4 }]);
    // Still applied once across the restart.
    const outcome = await restarted.apply(put(4, AGENT, 'Again'));
    expect(outcome.ok).toBe(true);
    expect(copyOf().put.manifest.name).toBe('Scout');
  });

  it('names the first 256 agents in its status and marks that there are more', async () => {
    const ids = Array.from(
      { length: 257 },
      (_, i) => `01KJXYKJYW4N8QGQ5W4G${String(i).padStart(6, '0')}`
    );
    for (const id of ids) await server.apply(put(1, id));
    const facts = server.facts();
    expect(facts.facts).toHaveLength(256);
    expect(facts.factsMore).toBe(true);
    expect(facts.facts.map((fact) => fact.agentId)).toEqual(ids.slice(0, 256));
  });

  it('refuses an id that is not a ULID before any path is made from it', async () => {
    for (const agentId of ['../../escape', 'scout', `${AGENT}/../x`]) {
      const outcome = await server.apply({ ...put(1), agentId } as AgentsSyncFactsPut);
      expect(outcome).toMatchObject({ ok: false, error: { status: 400 } });
    }
    expect(fs.existsSync(path.join(home, 'agent-computer'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(home), 'escape'))).toBe(false);
  });

  it('answers a save it cannot make with the fixed refusal', async () => {
    fs.writeFileSync(path.join(home, 'agent-computer'), 'not a folder');
    expect(await server.apply(put(1))).toEqual({
      ok: false,
      error: {
        status: 500,
        code: 'internal',
        message: 'This computer could not keep the agent’s copy.',
      },
    });
    expect(server.facts().facts).toEqual([]);
  });
});

describe('the synced copy is never read for a decision', () => {
  it('is named only by the copies module and the protected paths', () => {
    const src = path.resolve(import.meta.dirname, '../../../../..');
    const readers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (/\.tsx?$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (/SYNCED_COPIES_DIR|agent-computer\/synced|'agent-computer', 'synced'/.test(text)) {
            readers.push(path.relative(src, full));
          }
        }
      }
    };
    walk(src);
    expect(readers.sort()).toEqual([
      'services/core/protected-paths/protected-paths.ts',
      'services/core/session-relay/agent-sync/agent-sync-server.ts',
    ]);
  });
});
