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
 *    which is gone once it commits. Without a readable install id it does
 *    nothing: the fold stays uninstalled, so a non-ULID agent file reads as
 *    nothing and that agent stays unregistered until the id is back.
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
import {
  agentIdFoldConfigured,
  foldAgentId,
  FOLDED_AGENT_ID_PREFIX,
} from '@dorkos/shared/agent-id-fold';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { MANIFEST_DIR, MANIFEST_FILE, readManifest } from '@dorkos/shared/manifest';
import { auditEvents, eq, rekeyAgentRows, type Db } from '@dorkos/db';
import { patchJsonFile, writeBackFoldedId, type AgentIdSet } from '@dorkos/mesh';
import { logger } from '../../../lib/logger.js';
import { configManager } from '../../../services/core/config-manager.js';
import { readInstanceId } from '../../../lib/instance-id.js';
import { configureAgentIdFold } from '../../../lib/identity/agent-id-fold.js';
import { appendAuditRow } from '../../../services/audit/audit-append.js';
import { SYSTEM_ACCOUNT_ID } from '../../../services/audit/account-ids.js';
import type { ActivityService } from '../../../services/activity/activity-service.js';
import type { ServerRefs } from '../../server-refs.js';
import { moveBrowserGrants, readBindingKey } from './agent-id-fold/browser-grants.js';
import { holdAgent, storeMovers } from './agent-id-fold/stores.js';
import type {
  AgentIdConfigPort,
  AgentIdDiskContext,
  FoldedAgentId,
} from './agent-id-fold/types.js';

export type { FoldedAgentId } from './agent-id-fold/types.js';
export { AGENT_ID_CONFIG_KEYS, AGENT_ID_STORES } from './agent-id-fold/stores.js';

/** The audit action each fold writes, and the record the disk half reads. */
export const AGENT_ID_FOLDED_ACTION = 'agent.id_folded';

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
  const none: DatabaseFoldResult = { folded: [], taken: [], failed: [] };
  try {
    const installId = await readInstanceId(input.dorkHome);
    if (!installId) {
      logger.warn(
        '[Mesh] Agent ids are not folded this start: the install id could not be read. An agent ' +
          'whose file names an id that is not a ULID stays unregistered until it can be.',
        { event: 'mesh.identity.fold_unconfigured' }
      );
      return none;
    }
    configureAgentIdFold(installId);
    return foldAgentIdsInDatabase(input.db, { dorkHome: input.dorkHome });
  } catch (err) {
    logger.error('[Mesh] The agent id fold could not run this start', {
      event: 'mesh.identity.fold_boot_failed',
      err: err instanceof Error ? err.message : String(err),
    });
    return none;
  }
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
            actor: { accountId: SYSTEM_ACCOUNT_ID, kind: 'system', name: 'DorkOS' },
            source: { surface: 'system' },
            action: AGENT_ID_FOLDED_ACTION,
            operation: 'modify',
            target: { type: 'agent', id: newId, name: row.name },
            outcome: 'ok',
            change: [
              { field: 'id', before: row.id, after: newId },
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
  return result;
}

/** Every old-to-new pair the audit log holds, oldest first. */
function foldsOnRecord(db: Db): FoldedAgentId[] {
  const rows = db
    .select({ change: auditEvents.change })
    .from(auditEvents)
    .where(eq(auditEvents.action, AGENT_ID_FOLDED_ACTION))
    .all();
  const folds: FoldedAgentId[] = [];
  for (const { change } of rows) {
    try {
      const [first] = JSON.parse(change ?? '[]') as { before?: unknown; after?: unknown }[];
      if (typeof first?.before === 'string' && typeof first.after === 'string') {
        folds.push({ oldId: first.before, newId: first.after });
      }
    } catch {
      // An entry nobody can read names nothing to put right.
    }
  }
  return folds;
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
async function moveReferences(projectPath: string, fold: FoldedAgentId): Promise<void> {
  const file = path.join(projectPath, MANIFEST_DIR, MANIFEST_FILE);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf-8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const set: Record<string, string> = {};
  if (raw.reportsTo === fold.oldId) set.reportsTo = fold.newId;
  if (raw.createdBy === fold.oldId) set.createdBy = fold.newId;
  if (Object.keys(set).length > 0) await patchJsonFile(file, { set });
}

/**
 * Put right every store that still names an old agent id. Never throws.
 *
 * @param _refs - The server's live references, taken like every startup step's.
 * @param input.db - The database, for the audit entries and the agents.
 * @param input.dorkHome - DorkOS's data directory.
 * @param input.activity - Where each written-back agent file gets its line.
 * @param input.relayDir - Relay's data directory; the configured one when absent.
 * @param input.config - `config.json`; the config manager when absent.
 */
export async function finishAgentIdFoldOnBoot(
  _refs: ServerRefs | undefined,
  input: {
    db: Db;
    dorkHome: string;
    activity: Pick<ActivityService, 'emit'>;
    relayDir?: string;
    config?: AgentIdConfigPort;
  }
): Promise<void> {
  if (!agentIdFoldConfigured()) return;
  try {
    await finishFolds({
      ...input,
      relayDir:
        input.relayDir ?? configManager.get('relay').dataDir ?? path.join(input.dorkHome, 'relay'),
      config: input.config ?? configManager,
    });
  } catch (err) {
    logger.error('[Mesh] The agent id fold could not finish on disk this start', {
      event: 'mesh.identity.fold_disk_failed',
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

async function finishFolds(input: {
  db: Db;
  dorkHome: string;
  relayDir: string;
  config: AgentIdConfigPort;
  activity: Pick<ActivityService, 'emit'>;
}): Promise<void> {
  const ctx: AgentIdDiskContext = {
    dorkHome: input.dorkHome,
    relayDir: input.relayDir,
    config: input.config,
  };
  const sqlite = input.db.$client;
  // Only agents whose id is folded can still have a file to write back.
  const folded = sqlite
    .prepare('SELECT id, project_path AS path FROM agents WHERE substr(id, 1, 10) = ?')
    .all(FOLDED_AGENT_ID_PREFIX) as { id: string; path: string }[];
  const onAgentIdSet = recordAgentIdSet(input.activity);
  for (const agent of folded) {
    const rawId = await rawIdAt(agent.path);
    if (rawId === undefined || rawId === agent.id) continue;
    const manifest = await readManifest(agent.path, logger);
    if (manifest?.id === agent.id)
      await writeBackFoldedId(manifest, agent.path, { logger, onAgentIdSet });
  }

  const done = await foldsDone(input.dorkHome);
  const pending = foldsOnRecord(input.db).filter((fold) => !done.has(fold.oldId));
  if (pending.length === 0) return;
  const paths = (
    sqlite.prepare('SELECT project_path AS path FROM agents').all() as { path: string }[]
  ).map((row) => row.path);
  for (const fold of pending) {
    let finished = true;
    let permissionFailed = false;
    const home = folded.find((agent) => agent.id === fold.newId)?.path;
    if (home !== undefined) {
      const rawId = await rawIdAt(home);
      if (rawId !== undefined && rawId !== fold.newId) finished = false;
    }
    for (const projectPath of paths) {
      try {
        await moveReferences(projectPath, fold);
      } catch (err) {
        finished = false;
        logger.warn('[Mesh] Could not point an agent file at a folded id; tried again next start', {
          event: 'mesh.identity.fold_reference_failed',
          agentId: fold.newId,
          projectPath,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    for (const [name, store] of storeMovers()) {
      try {
        await store.move!(ctx, fold);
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
    if (permissionFailed) {
      // Fail closed: the agent's own settings are narrowed until its screen runs.
      try {
        await holdAgent(ctx, fold.newId);
      } catch (err) {
        logger.error('[Mesh] Could not hold an agent whose permissions did not move', {
          event: 'mesh.identity.fold_hold_failed',
          agentId: fold.newId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (finished) done.add(fold.oldId);
  }
  await writeFileAtomic(
    path.join(input.dorkHome, AGENT_ID_FOLDS_DONE_FILE),
    JSON.stringify([...done])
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
