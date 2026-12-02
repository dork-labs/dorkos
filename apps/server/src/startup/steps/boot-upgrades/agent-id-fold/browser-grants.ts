/**
 * An agent's browser grants move with its folded id (DOR-5604).
 *
 * A grant to use a browser profile is a row signed with the server's binding
 * key over the profile, the agent's id and its real folder. The server holds the
 * key, so the move checks each grant under the old id and signs it again under
 * the new one, inside the agent's fold transaction. A grant whose signature does
 * not check (no key, a folder that is gone, a forged row) is dropped, never
 * signed: the person grants it again, and nothing opens that was not granted.
 * The agent's own profile, `agent-<id>`, is renamed with it, and the disk half
 * moves its folder.
 *
 * @module startup/steps/boot-upgrades/agent-id-fold/browser-grants
 */
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { signBinding } from '../../../../services/session/local-browser/profile-store.js';
import { BROWSER_PROFILES_FOLDER } from '../../../../services/session/local-browser/profile-folders.js';
import type { FoldedAgentId } from './types.js';

/** The binding key, read only: a missing or wrong-size key is no key. */
export function readBindingKey(dorkHome: string): Buffer | undefined {
  try {
    const key = readFileSync(path.join(dorkHome, BROWSER_PROFILES_FOLDER, '.binding-key'));
    return key.length === 32 ? key : undefined;
  } catch {
    return undefined;
  }
}

/** The agent's own profile id. */
export const ownProfileId = (agentId: string) => `agent-${agentId}`;

/** What the grants a move found came to. */
export interface BrowserGrantMove {
  /** Grants signed again under the new id. */
  readonly moved: number;
  /** Grants dropped because their signature did not check. */
  readonly dropped: number;
}

/**
 * Move one agent's browser grants and its own profile, inside the caller's
 * transaction.
 *
 * @param sqlite - The connection, inside the fold's transaction.
 * @param fold - The old id and the new one.
 * @param deps.key - The binding key, when there is one.
 * @param deps.projectPath - The agent's folder, as registered.
 */
export function moveBrowserGrants(
  sqlite: Database.Database,
  fold: FoldedAgentId,
  deps: { key: Buffer | undefined; projectPath: string }
): BrowserGrantMove {
  const oldOwn = ownProfileId(fold.oldId);
  const newOwn = ownProfileId(fold.newId);
  // Every grant the move touches: the agent's own, and any other agent's on the
  // agent's own profile, which is renamed. Each is checked as it stands now.
  const grants = sqlite
    .prepare(
      'SELECT profile_id AS profileId, agent_id AS agentId, created_at AS createdAt, signature FROM agent_browser_profile_agents WHERE agent_id = ? OR profile_id = ?'
    )
    .all(fold.oldId, oldOwn) as {
    profileId: string;
    agentId: string;
    createdAt: string;
    signature: string;
  }[];
  const folderOf = (agentId: string): string | undefined => {
    const projectPath =
      agentId === fold.oldId
        ? deps.projectPath
        : (
            sqlite.prepare('SELECT project_path AS path FROM agents WHERE id = ?').get(agentId) as
              { path: string } | undefined
          )?.path;
    if (projectPath === undefined) return undefined;
    try {
      return realpathSync(projectPath);
    } catch {
      return undefined;
    }
  };
  const checked = grants.flatMap((grant) => {
    const folder = folderOf(grant.agentId);
    const valid =
      deps.key !== undefined &&
      folder !== undefined &&
      grant.signature ===
        signBinding(deps.key, {
          profileId: grant.profileId,
          agentId: grant.agentId,
          agentFolder: folder,
          createdAt: grant.createdAt,
        });
    return valid ? [{ ...grant, folder: folder! }] : [];
  });

  const own = sqlite
    .prepare('SELECT label, created_at AS createdAt FROM agent_browser_profiles WHERE id = ?')
    .get(oldOwn) as { label: string; createdAt: string } | undefined;
  sqlite
    .prepare('DELETE FROM agent_browser_profile_agents WHERE agent_id = ? OR profile_id = ?')
    .run(fold.oldId, oldOwn);
  if (own) {
    sqlite
      .prepare(
        'INSERT OR IGNORE INTO agent_browser_profiles (id, label, created_at) VALUES (?, ?, ?)'
      )
      .run(newOwn, own.label, own.createdAt);
    sqlite.prepare('DELETE FROM agent_browser_profiles WHERE id = ?').run(oldOwn);
  }
  const insert = sqlite.prepare(
    'INSERT OR REPLACE INTO agent_browser_profile_agents (profile_id, agent_id, created_at, signature) VALUES (?, ?, ?, ?)'
  );
  for (const grant of checked) {
    const profileId = grant.profileId === oldOwn ? newOwn : grant.profileId;
    const agentId = grant.agentId === fold.oldId ? fold.newId : grant.agentId;
    insert.run(
      profileId,
      agentId,
      grant.createdAt,
      signBinding(deps.key!, {
        profileId,
        agentId,
        agentFolder: grant.folder,
        createdAt: grant.createdAt,
      })
    );
  }
  return { moved: checked.length, dropped: grants.length - checked.length };
}
