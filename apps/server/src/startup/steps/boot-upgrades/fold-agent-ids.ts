/**
 * Startup steps: give every agent registered under an id that is not a ULID
 * its folded id (DOR-5604), before anything reads an agent id.
 *
 * Two halves, because they are made safe two different ways:
 *
 * 1. {@link foldAgentIdsOnBoot} runs right after the database migrations and
 *    before every service. It installs the fold with this install's id, then
 *    moves each such agent's rows (`AGENT_ID_REKEY` in `@dorkos/db`) and its
 *    browser grants, and writes one audit entry for it, all in one transaction
 *    per agent. It is triggered by an `agents` row whose id is not a ULID,
 *    which is gone once it commits. Without a usable install id it moves
 *    nothing: the fold stays uninstalled, so a non-ULID agent file reads as
 *    nothing and that agent stays unregistered until the id is back. Either
 *    way it then installs the pairs its own audit entries record
 *    (`agent-id-fold/recorded-folds.ts`), so a record under an old name still
 *    names its agent (DOR-5632).
 * 2. {@link finishAgentIdFoldOnBoot} runs once the Activity service exists and
 *    before the permission stores, Relay or Mesh start. It puts right what still
 *    names an old id outside the database (`agent-id-fold/stores.ts`), finding
 *    the old ids in the audit entries the first half wrote, so a crash between
 *    the halves, or a folder that has gone, leaves nothing behind for good. A
 *    fold whose every store moved is recorded as done and not looked at again.
 *    A permission store that cannot move holds the agent at its screen, so
 *    nothing it touched widens.
 *
 * There is no undo: an older DorkOS reads a folded id like any other.
 *
 * @module startup/steps/boot-upgrades/fold-agent-ids
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { agentIdFoldConfigured, foldAgentId, keepLiveOldNames } from '@dorkos/shared/agent-id-fold';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { MANIFEST_DIR, MANIFEST_FILE, readManifest } from '@dorkos/shared/manifest';
import { rekeyAgentRows, type Db } from '@dorkos/db';
import { patchJsonFile, writeBackFoldedId, type AgentIdSet } from '@dorkos/mesh';
import { logger } from '../../../lib/logger.js';
import { bootProgress } from '../../boot-watch/boot-progress.js';
import { configManager } from '../../../services/core/config-manager.js';
import {
  forbidInstanceIdCreation,
  markInstanceIdUnusable,
  readInstanceId,
  repairInstanceId,
} from '../../../lib/instance-id.js';
import { configureAgentIdFold } from '../../../lib/identity/agent-id-fold.js';
import { appendAuditRow } from '../../../services/record/audit/audit-append.js';
import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import type { ServerRefs } from '../../server-refs.js';
import { moveBrowserGrants, readBindingKey } from './agent-id-fold/browser-grants.js';
import { storeMovers } from './agent-id-fold/stores.js';
import {
  AGENT_ID_FOLD_ACTOR,
  AGENT_ID_FOLDED_ACTION,
  loadRecordedFolds,
  readRecordedFolds,
} from './agent-id-fold/recorded-folds.js';
import type {
  AgentIdConfigPort,
  AgentIdDiskContext,
  FoldedAgentId,
} from './agent-id-fold/types.js';

export type { FoldedAgentId } from './agent-id-fold/types.js';
export { AGENT_ID_CONFIG_KEYS, AGENT_ID_STORES } from './agent-id-fold/stores.js';

export { AGENT_ID_FOLDED_ACTION } from './agent-id-fold/recorded-folds.js';

/** Where the disk half records the folds it finished, so a later start skips them. */
export const AGENT_ID_FOLDS_DONE_FILE = path.join('state', 'agent-id-folds.json');

/** What the database half did. */
export interface DatabaseFoldResult {
  /** Agents moved to their folded id. */
  readonly folded: FoldedAgentId[];
  /** Agents left alone because another agent already holds their folded id (A1). */
  readonly taken: string[];
  /** Agents whose move failed; each keeps its old id and is tried again next start. */
  readonly failed: string[];
}

/**
 * Install the fold and move every non-ULID agent's rows. Never throws.
 *
 * @param _refs - The server's live references, taken like every startup step's.
 * @param input.db - The migrated database.
 * @param input.dorkHome - DorkOS's data directory, for the install id.
 */
export async function foldAgentIdsOnBoot(
  _refs: ServerRefs | undefined,
  input: { db: Db; dorkHome: string }
): Promise<DatabaseFoldResult> {
  let result: DatabaseFoldResult = { folded: [], taken: [], failed: [] };
  let installId: string | undefined;
  try {
    installId = await installIdForFold(input.db, input.dorkHome);
    if (installId) {
      configureAgentIdFold(installId);
      result = foldAgentIdsInDatabase(input.db, { dorkHome: input.dorkHome });
    } else {
      logger.warn(
        '[Mesh] Agent ids are not folded this start: the install id is missing, unreadable or ' +
          'not the one agents were folded with. An agent whose file names an id that is not a ' +
          'ULID stays unregistered until it is back.',
        { event: 'mesh.identity.fold_unconfigured' }
      );
    }
  } catch (err) {
    logger.error('[Mesh] The agent id fold could not run this start', {
      event: 'mesh.identity.fold_boot_failed',
      err: err instanceof Error ? err.message : String(err),
    });
  } finally {
    // The fold's own entries hold with or without the install id, and even when
    // the move above failed (DOR-5632, M1): an old name in a record still names
    // its agent this start. Read after the move, so its new entries count too.
    try {
      const loaded = loadRecordedFolds(input.db, installId);
      // An agent folded on this very start makes the id just as fixed (S-c).
      if (loaded.folds.length > 0 || loaded.held.length > 0) forbidInstanceIdCreation();
    } catch (err) {
      logger.error("[Mesh] The agent id fold's own records could not be read this start", {
        event: 'mesh.identity.fold_records_failed',
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // The move above is synchronous: the boot beat could not run through it.
  bootProgress.mark('agent ids folded');
  return result;
}

/**
 * The install id the fold is salted with. While no agent has been folded from
 * it, a missing, empty or unreadable id is written afresh, as it always was:
 * a new id moves nobody. Once an agent's id was folded from it, nothing makes
 * one again this run (S-c), even if the file goes while the server runs, since
 * a new one would fold the same file to another agent. An id that is missing,
 * unreadable, or readable but not the one the agents were folded with (P1)
 * is unusable: the fold stays off, and the person is told.
 */
async function installIdForFold(db: Db, dorkHome: string): Promise<string | undefined> {
  const found = await readInstanceId(dorkHome);
  // "Was folded" is the fold's own audit entries, not an id's shape (S-D).
  const recorded = readRecordedFolds(db, found);
  const folded = recorded.folds.length > 0 || recorded.held.length > 0;
  if (folded) forbidInstanceIdCreation();
  if (found && !recorded.installIdMismatch) return found;
  if (found || folded) {
    markInstanceIdUnusable();
    return undefined;
  }
  return repairInstanceId(dorkHome);
}

/**
 * Move every agent registered under a non-ULID id to its folded id, one
 * transaction per agent: its rows, its browser grants, then its audit entry
 * (Security's A3). The fold must already be installed.
 *
 * @param db - The migrated database.
 * @param opts.dorkHome - DorkOS's data directory, for the browser binding key.
 */
export function foldAgentIdsInDatabase(db: Db, opts: { dorkHome: string }): DatabaseFoldResult {
  const sqlite = db.$client;
  const rows = sqlite.prepare('SELECT id, name, project_path AS path FROM agents').all() as {
    id: string;
    name: string;
    path: string;
  }[];
  const result: DatabaseFoldResult = { folded: [], taken: [], failed: [] };
  const key = readBindingKey(opts.dorkHome);
  for (const row of rows) {
    if (AGENT_ID_PATTERN.test(row.id)) continue;
    const newId = foldAgentId(row.id);
    if (newId === null) continue;
    // Security's A1: the agent that already holds the id keeps it, untouched.
    if (sqlite.prepare('SELECT 1 FROM agents WHERE id = ?').get(newId)) {
      logger.warn('[Mesh] An agent keeps an id that is not a ULID: its folded id is taken', {
        event: 'mesh.identity.fold_taken',
        agentId: row.id,
        projectPath: row.path,
      });
      result.taken.push(row.id);
      continue;
    }
    const fold = { oldId: row.id, newId };
    try {
      db.transaction(
        (tx) => {
          sqlite.pragma('defer_foreign_keys = ON');
          const moved = rekeyAgentRows(sqlite, row.id, newId);
          const browser = moveBrowserGrants(sqlite, fold, { key, projectPath: row.path });
          appendAuditRow(tx, {
            actor: AGENT_ID_FOLD_ACTOR,
            source: { surface: 'system' },
            action: AGENT_ID_FOLDED_ACTION,
            operation: 'modify',
            target: { type: 'agent', id: newId, name: row.name },
            outcome: 'ok',
            change: [
              { field: 'id', before: row.id, after: newId },
              // The agent's folder, so a later start can tell it is the same agent (S-C).
              { field: 'projectPath', after: row.path },
              ...Object.entries(moved).map(([table, n]) => ({ field: `rows.${table}`, after: n })),
              ...(browser.moved || browser.dropped
                ? [
                    {
                      field: 'browserGrants',
                      after: { moved: browser.moved, dropped: browser.dropped },
                    },
                  ]
                : []),
            ],
            reason: 'Its agent file named it by an id other computers cannot carry.',
            summary: `Gave ${row.name} a new id. Its rows and grants moved with it.`,
          });
        },
        { behavior: 'immediate' }
      );
      result.folded.push(fold);
    } catch (err) {
      logger.warn('[Mesh] Could not move an agent to its folded id; it is tried again next start', {
        event: 'mesh.identity.fold_failed',
        agentId: row.id,
        err: err instanceof Error ? err.message : String(err),
      });
      result.failed.push(row.id);
    }
  }
  // An old name still some agent's own id is that agent's in every record (N-a).
  keepLiveOldNames([...result.taken, ...result.failed]);
  return result;
}

/** The folds already finished, by old id. */
async function foldsDone(dorkHome: string): Promise<Set<string>> {
  try {
    const raw: unknown = JSON.parse(
      await fs.readFile(path.join(dorkHome, AGENT_ID_FOLDS_DONE_FILE), 'utf-8')
    );
    return new Set(
      Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
    );
  } catch {
    return new Set();
  }
}

/** The raw id an agent file holds, or `undefined` when there is none to read. */
async function rawIdAt(projectPath: string): Promise<string | undefined> {
  try {
    const raw: unknown = JSON.parse(
      await fs.readFile(path.join(projectPath, MANIFEST_DIR, MANIFEST_FILE), 'utf-8')
    );
    const id = (raw as { id?: unknown } | null)?.id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Point the `reportsTo` and `createdBy` another agent's file names by the old id
 * at the new one, editing only those values (M4).
 */
async function moveReferences(projectPath: string, fold: FoldedAgentId): Promise<boolean> {
  const file = path.join(projectPath, MANIFEST_DIR, MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch (err) {
    // A file that is gone or does not parse names nothing here; if a person fixes
    // it later, the registry still folds an old name it carries (S-f).
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('[Mesh] Skipped an agent file that could not be read while moving a folded id', {
        event: 'mesh.identity.fold_reference_skipped',
        projectPath,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  const set: Record<string, string> = {};
  if (record.reportsTo === fold.oldId) set.reportsTo = fold.newId;
  if (record.createdBy === fold.oldId) set.createdBy = fold.newId;
  return Object.keys(set).length > 0 ? patchJsonFile(file, { set }) : false;
}

/**
 * Put right every store that still names an old agent id. Never throws.
 *
 * @returns The agents held pending in memory this run, because a store whose
 *   loss would widen them did not move (R2-M1). The caller hands them to the
 *   arrival record; nothing is written for them.
 * @param _refs - The server's live references, taken like every startup step's.
 * @param input.db - The database, for the audit entries and the agents.
 * @param input.dorkHome - DorkOS's data directory.
 * @param input.activityService - Where each written-back agent file gets its line.
 * @param input.relayDir - Relay's data directory; the configured one when absent.
 * @param input.config - `config.json`; the config manager when absent.
 */
export async function finishAgentIdFoldOnBoot(
  _refs: ServerRefs | undefined,
  input: {
    db: Db;
    dorkHome: string;
    activityService: Pick<ActivityService, 'emit'>;
    relayDir?: string;
    config?: AgentIdConfigPort;
  }
): Promise<string[]> {
  try {
    return await finishFolds({
      db: input.db,
      dorkHome: input.dorkHome,
      activity: input.activityService,
      relayDir:
        input.relayDir ?? configManager.get('relay').dataDir ?? path.join(input.dorkHome, 'relay'),
      config: input.config ?? configManager,
    });
  } catch (err) {
    logger.error('[Mesh] The agent id fold could not finish on disk this start', {
      event: 'mesh.identity.fold_disk_failed',
      err: err instanceof Error ? err.message : String(err),
    });
    // The agents two of the fold's records disagree about stay held (P2).
    try {
      return readRecordedFolds(input.db, undefined).held;
    } catch {
      return [];
    }
  }
}

async function finishFolds(input: {
  db: Db;
  dorkHome: string;
  relayDir: string;
  config: AgentIdConfigPort;
  activity: Pick<ActivityService, 'emit'>;
}): Promise<string[]> {
  const ctx: AgentIdDiskContext = {
    dorkHome: input.dorkHome,
    relayDir: input.relayDir,
    config: input.config,
  };
  const sqlite = input.db.$client;
  // The fold's own entries, checked against the install id when it can be read
  // (P1); with none, the pairs alone carry limits, holds and pending marks.
  const installId = agentIdFoldConfigured() ? await readInstanceId(input.dorkHome) : undefined;
  const recorded = readRecordedFolds(input.db, installId);
  const newIds = new Set(recorded.folds.map((fold) => fold.newId));
  // Only agents a fold moved can still have a file to write back (S-D).
  const folded = (
    sqlite.prepare('SELECT id, project_path AS path FROM agents').all() as {
      id: string;
      path: string;
    }[]
  ).filter((agent) => newIds.has(agent.id));
  const onAgentIdSet = recordAgentIdSet(input.activity);
  // Writing an agent file back needs the fold itself: an old id is read through it.
  for (const agent of agentIdFoldConfigured() ? folded : []) {
    const rawId = await rawIdAt(agent.path);
    if (rawId === undefined || rawId === agent.id) continue;
    const manifest = await readManifest(agent.path, logger);
    if (manifest?.id === agent.id)
      await writeBackFoldedId(manifest, agent.path, { logger, onAgentIdSet });
  }

  const done = await foldsDone(input.dorkHome);
  const pending = recorded.folds.filter((fold) => !done.has(fold.oldId));
  // Two of the fold's own entries that disagree hold both agents (P2).
  const held: string[] = [...recorded.held];
  if (pending.length === 0) return held;
  const agents = sqlite.prepare('SELECT name, project_path AS path FROM agents').all() as {
    name: string;
    path: string;
  }[];
  for (const fold of pending) {
    // A pair not checked against the install id carries forward and drops
    // nothing, so the fold is finished only once a checked start moves it (P3).
    let finished = fold.verified;
    let permissionFailed = false;
    const move = { oldId: fold.oldId, newId: fold.newId, carryOnly: !fold.verified };
    const home = folded.find((agent) => agent.id === fold.newId)?.path;
    if (home !== undefined) {
      const rawId = await rawIdAt(home);
      if (rawId !== undefined && rawId !== fold.newId) finished = false;
    }
    // Another agent's reportsTo/createdBy, like every store that grants an agent
    // something, moves only on a pair its own folder backs (P3).
    for (const agent of fold.trusted ? agents : []) {
      try {
        if (await moveReferences(agent.path, fold))
          recordReferenceMoved(input.activity, agent, fold);
      } catch (err) {
        finished = false;
        logger.warn('[Mesh] Could not point an agent file at a folded id; tried again next start', {
          event: 'mesh.identity.fold_reference_failed',
          agentId: fold.newId,
          projectPath: agent.path,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    for (const [name, store] of storeMovers()) {
      if (store.grants === true && !fold.trusted) continue;
      try {
        await store.move!(ctx, move);
      } catch (err) {
        finished = false;
        permissionFailed ||= store.permission === true;
        logger.warn(
          '[Mesh] Could not move what an old agent id still names; tried again next start',
          {
            event: 'mesh.identity.fold_store_failed',
            agentId: fold.newId,
            store: name,
            err: err instanceof Error ? err.message : String(err),
          }
        );
      }
    }
    // Fail closed, with no disk write that could fail the same way: the agent is
    // pending in memory, so its own settings are narrowed on read this run.
    if (permissionFailed) held.push(fold.newId);
    if (finished) done.add(fold.oldId);
  }
  try {
    await writeFileAtomic(
      path.join(input.dorkHome, AGENT_ID_FOLDS_DONE_FILE),
      JSON.stringify([...done])
    );
  } catch (err) {
    logger.warn('[Mesh] Could not record the finished agent id folds; they run again next start', {
      event: 'mesh.identity.fold_done_unsaved',
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return held;
}

/** One line in an agent's activity when its file now names another agent's folded id (N-3). */
function recordReferenceMoved(
  activity: Pick<ActivityService, 'emit'>,
  agent: { name: string; path: string },
  fold: FoldedAgentId
): void {
  void activity
    .emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'agent',
      eventType: 'agent.reference_moved',
      resourceType: 'agent',
      resourceLabel: agent.name,
      summary: `Pointed ${agent.name}'s agent file at an agent's new id.`,
      linkPath: '/agents',
      metadata: { oldId: fold.oldId, newId: fold.newId, path: agent.path },
    })
    .catch((err: unknown) =>
      logger.warn('[Mesh] could not record a moved agent reference in the activity feed', {
        err: err instanceof Error ? err.message : String(err),
      })
    );
}

/**
 * The line an agent's activity gets when its file is written with its folded id
 * (t1m: the person who sees the diff can find the reason).
 *
 * @param activity - The Activity writer.
 * @returns The callback Mesh and the boot step hand each written file to.
 */
export function recordAgentIdSet(
  activity: Pick<ActivityService, 'emit'>
): (fact: AgentIdSet) => void {
  return (fact) => {
    void activity
      .emit({
        actorType: 'system',
        actorLabel: 'DorkOS',
        category: 'agent',
        eventType: 'agent.id_set',
        resourceType: 'agent',
        resourceId: fact.id,
        resourceLabel: fact.name,
        summary: `Gave ${fact.name} a new id its agent file can carry to other computers.`,
        linkPath: '/agents',
        metadata: { oldId: fact.oldId, newId: fact.id, path: fact.projectPath },
      })
      .catch((err: unknown) =>
        logger.warn('[Mesh] could not record a folded agent id in the activity feed', {
          agentId: fact.id,
          err: err instanceof Error ? err.message : String(err),
        })
      );
  };
}
