/**
 * An agent's browser grants are checked under its old id and signed again under
 * its folded one, and its own profile is renamed with it (DOR-5604). A grant
 * whose signature does not check is dropped, never signed. Real database.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signBinding } from '../../../../../services/session/local-browser/profile-store.js';
import { moveBrowserGrants, readBindingKey } from '../browser-grants.js';
import { OLD, insertAgent, useFoldWorld } from './fold-fixture.js';

const world = useFoldWorld();
const KEY = Buffer.alloc(32, 7);

/** The agent's folder, a binding key, its own profile and one shared profile, granted under OLD. */
function granted(signature?: (profileId: string, folder: string) => string) {
  const { db, home } = world();
  const folder = path.join(home, 'agents', 'support');
  mkdirSync(folder, { recursive: true });
  const real = realpathSync(folder);
  mkdirSync(path.join(home, 'browser-profiles'), { recursive: true });
  writeFileSync(path.join(home, 'browser-profiles', '.binding-key'), KEY);
  insertAgent(db, OLD, folder);
  const insertProfile = db.$client.prepare(
    "INSERT INTO agent_browser_profiles (id, label, created_at) VALUES (?, ?, '2026-12-01T00:00:00Z')"
  );
  insertProfile.run(`agent-${OLD}`, 'Support · browser');
  insertProfile.run('11111111-1111-4111-8111-111111111111', 'Shared');
  const grant = db.$client.prepare(
    "INSERT INTO agent_browser_profile_agents (profile_id, agent_id, created_at, signature) VALUES (?, ?, '2026-12-01T00:00:00Z', ?)"
  );
  for (const profileId of [`agent-${OLD}`, '11111111-1111-4111-8111-111111111111']) {
    grant.run(
      profileId,
      OLD,
      signature?.(profileId, real) ??
        signBinding(KEY, {
          profileId,
          agentId: OLD,
          agentFolder: real,
          createdAt: '2026-12-01T00:00:00Z',
        })
    );
  }
  return { folder, real };
}

const grantsOf = () =>
  world()
    .db.$client.prepare(
      'SELECT profile_id AS profileId, agent_id AS agentId, signature FROM agent_browser_profile_agents ORDER BY profile_id'
    )
    .all() as { profileId: string; agentId: string; signature: string }[];

describe('moveBrowserGrants', () => {
  it('signs each checked grant again under the new id and renames the own profile', () => {
    const { folder, real } = granted();
    const { db, fold } = world();

    const moved = db.transaction(() =>
      moveBrowserGrants(db.$client, fold, {
        key: readBindingKey(world().home),
        projectPath: folder,
      })
    );

    expect(moved).toEqual({ moved: 2, dropped: 0 });
    const own = `agent-${fold.newId}`;
    expect(grantsOf()).toEqual(
      [own, '11111111-1111-4111-8111-111111111111'].sort().map((profileId) => ({
        profileId,
        agentId: fold.newId,
        signature: signBinding(KEY, {
          profileId,
          agentId: fold.newId,
          agentFolder: real,
          createdAt: '2026-12-01T00:00:00Z',
        }),
      }))
    );
    expect(db.$client.prepare('SELECT id FROM agent_browser_profiles ORDER BY id').all()).toEqual(
      [{ id: '11111111-1111-4111-8111-111111111111' }, { id: own }].sort((a, b) =>
        a.id.localeCompare(b.id)
      )
    );
  });

  it('drops a grant whose signature does not check, and signs nothing for it', () => {
    const { folder } = granted(() => 'f'.repeat(64));
    const { db, fold } = world();

    const moved = db.transaction(() =>
      moveBrowserGrants(db.$client, fold, {
        key: readBindingKey(world().home),
        projectPath: folder,
      })
    );

    expect(moved).toEqual({ moved: 0, dropped: 2 });
    expect(grantsOf()).toEqual([]);
  });

  it("signs again another agent's checked grant on the renamed own profile (N-1)", () => {
    const { folder } = granted();
    const { db, home, fold } = world();
    const otherFolder = path.join(home, 'agents', 'other');
    mkdirSync(otherFolder, { recursive: true });
    const OTHER = '01JQXYZ0THERAGENT000000000';
    insertAgent(db, OTHER, otherFolder);
    db.$client
      .prepare(
        "INSERT INTO agent_browser_profile_agents (profile_id, agent_id, created_at, signature) VALUES (?, ?, '2026-12-01T00:00:00Z', ?)"
      )
      .run(
        `agent-${OLD}`,
        OTHER,
        signBinding(KEY, {
          profileId: `agent-${OLD}`,
          agentId: OTHER,
          agentFolder: realpathSync(otherFolder),
          createdAt: '2026-12-01T00:00:00Z',
        })
      );

    const moved = db.transaction(() =>
      moveBrowserGrants(db.$client, fold, { key: readBindingKey(home), projectPath: folder })
    );

    expect(moved).toEqual({ moved: 3, dropped: 0 });
    expect(grantsOf().find((grant) => grant.agentId === OTHER)).toEqual({
      profileId: `agent-${fold.newId}`,
      agentId: OTHER,
      signature: signBinding(KEY, {
        profileId: `agent-${fold.newId}`,
        agentId: OTHER,
        agentFolder: realpathSync(otherFolder),
        createdAt: '2026-12-01T00:00:00Z',
      }),
    });
  });
});
