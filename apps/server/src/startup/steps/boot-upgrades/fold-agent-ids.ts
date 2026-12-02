/**
 * Startup steps: give every agent registered under an id that is not a ULID
 * its folded id (DOR-5604), before anything reads an agent id.
 *
 * Two halves, because they are made safe two different ways:
 *
 * 1. {@link foldAgentIdsOnBoot} runs right after the database migrations and
 *    before every service. It installs the fold with this install's id, then
 *    moves each such agent's rows (`AGENT_ID_REKEY` in `@dorkos/db`) and writes
 *    one audit entry for it, all in one transaction per agent. It is triggered
 *    by an `agents` row whose id is not a ULID, which is gone once it commits.
 * 2. {@link finishAgentIdFoldOnBoot} runs once the Activity service exists and
 *    before Relay or Mesh start. It puts right what still names an old id on
 *    disk: the agent's `agent.json`, its Relay mailbox, the access rules, its
 *    Relay session and its chat bindings. It finds the old ids in the audit
 *    entries the first half wrote, and in any registered agent's file that still
 *    holds one, so a crash between the halves, or a folder that has gone,
 *    leaves nothing behind for good. Every step reads what is on disk first, so
 *    running it again does nothing.
 *
 * There is no undo: an older DorkOS reads a folded id like any other.
 *
 * @module startup/steps/boot-upgrades/fold-agent-ids
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { foldAgentId } from '@dorkos/shared/agent-id-fold';
import { readManifest } from '@dorkos/shared/manifest';
import { auditEvents, eq, rekeyAgentRows, type Db } from '@dorkos/db';
import { writeBackFoldedId, type AgentIdSet } from '@dorkos/mesh';
import { logger } from '../../../lib/logger.js';
import { getOrCreateInstanceId } from '../../../lib/instance-id.js';
import { configureAgentIdFold } from '../../../lib/identity/agent-id-fold.js';
import { appendAuditRow } from '../../../services/audit/audit-append.js';
import { SYSTEM_ACCOUNT_ID } from '../../../services/audit/account-ids.js';
import type { ActivityService } from '../../../services/activity/activity-service.js';
import type { ServerRefs } from '../../server-refs.js';

/** The audit action each fold writes, and the record the disk half reads. */
export const AGENT_ID_FOLDED_ACTION = 'agent.id_folded';

/** One agent whose id was folded. */
export interface FoldedAgentId {
  readonly oldId: string;
  readonly newId: string;
}

/**
 * Install the fold and move every non-ULID agent's rows. Never throws: an agent
 * whose move fails keeps its old id and is tried again next boot.
 *
 * @param _refs - The server's live references, taken like every startup step's.
 * @param input.db - The migrated database.
 * @param input.dorkHome - DorkOS's data directory, for the install id.
 * @returns The agents folded this boot.
 */
export async function foldAgentIdsOnBoot(
  _refs: ServerRefs,
  input: { db: Db; dorkHome: string }
): Promise<FoldedAgentId[]> {
  configureAgentIdFold(await getOrCreateInstanceId(input.dorkHome));
  return foldAgentIdsInDatabase(input.db);
}

/**
 * Move every agent registered under a non-ULID id to its folded id, one
 * transaction per agent: its rows, then its audit entry (Security's A3).
 * The fold must already be installed.
 *
 * @param db - The migrated database.
 * @returns The agents folded.
 */
export function foldAgentIdsInDatabase(db: Db): FoldedAgentId[] {
  const sqlite = db.$client;
  const rows = sqlite.prepare('SELECT id, name, project_path AS path FROM agents').all() as {
    id: string;
    name: string;
    path: string;
  }[];
  const folded: FoldedAgentId[] = [];
  for (const row of rows) {
    if (AGENT_ID_PATTERN.test(row.id)) continue;
    const newId = foldAgentId(row.id);
    if (newId === null) continue;
    // Security's A1: the agent that already holds the id keeps it, untouched.
    if (sqlite.prepare('SELECT 1 FROM agents WHERE id = ?').get(newId)) {
      logger.warn('[Mesh] an agent keeps an id that is not a ULID: its folded id is taken', {
        event: 'mesh.identity.fold_taken',
        agentId: row.id,
        projectPath: row.path,
      });
      continue;
    }
    try {
      db.transaction(
        (tx) => {
          sqlite.pragma('defer_foreign_keys = ON');
          const moved = rekeyAgentRows(sqlite, row.id, newId);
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
            ],
            reason: 'Its agent file named it by an id other computers cannot carry.',
            summary: `Gave ${row.name} a new id. Its rows and grants moved with it.`,
          });
        },
        { behavior: 'immediate' }
      );
      folded.push({ oldId: row.id, newId });
    } catch (err) {
      logger.warn('[Mesh] could not move an agent to its folded id; it is tried again next boot', {
        event: 'mesh.identity.fold_failed',
        agentId: row.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return folded;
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

/** Write `content` to `file` through a temporary file, so a crash leaves the old one whole. */
async function writeAtomically(file: string, content: string): Promise<void> {
  const temporary = `${file}.${process.pid}.fold.tmp`;
  await fs.writeFile(temporary, content, 'utf-8');
  await fs.rename(temporary, file);
}

/** Read and parse a JSON file, or `undefined` when it is absent or unreadable. */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch {
    return undefined;
  }
}

/** The last token of a Relay agent subject, swapped when it is `oldId`. */
function foldedSubject(subject: string, fold: FoldedAgentId): string {
  return subject.startsWith('relay.agent.') && subject.endsWith(`.${fold.oldId}`)
    ? subject.slice(0, subject.length - fold.oldId.length) + fold.newId
    : subject;
}

/** Move what an old mailbox still holds into the new one, then remove it. */
async function moveMailboxes(mailboxes: string, fold: FoldedAgentId): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(mailboxes);
  } catch {
    return;
  }
  for (const name of names) {
    const target = foldedSubject(name, fold);
    if (target === name) continue;
    for (const sub of ['tmp', 'new', 'cur', 'failed']) {
      let files: string[];
      try {
        files = await fs.readdir(path.join(mailboxes, name, sub));
      } catch {
        continue;
      }
      await fs.mkdir(path.join(mailboxes, target, sub), { recursive: true, mode: 0o700 });
      for (const file of files) {
        await fs.rename(
          path.join(mailboxes, name, sub, file),
          path.join(mailboxes, target, sub, file)
        );
      }
    }
    await fs.rm(path.join(mailboxes, name), { recursive: true, force: true });
  }
}

/** Point the access rules that name the old subject at the new one. */
async function foldAccessRules(relayDir: string, fold: FoldedAgentId): Promise<void> {
  const file = path.join(relayDir, 'access-rules.json');
  const rules = await readJson(file);
  if (!Array.isArray(rules)) return;
  let changed = false;
  const next = rules.map((rule: unknown) => {
    if (typeof rule !== 'object' || rule === null) return rule;
    const r = rule as { from?: unknown; to?: unknown };
    const from = typeof r.from === 'string' ? foldedSubject(r.from, fold) : r.from;
    const to = typeof r.to === 'string' ? foldedSubject(r.to, fold) : r.to;
    if (from === r.from && to === r.to) return rule;
    changed = true;
    return { ...rule, from, to };
  });
  if (changed) await writeAtomically(file, JSON.stringify(next, null, 2));
}

/** Move the agent's Relay session (keyed by agent id) to the new id. */
async function foldAgentSessions(relayDir: string, fold: FoldedAgentId): Promise<void> {
  const file = path.join(relayDir, 'agent-sessions.json');
  const sessions = await readJson(file);
  if (typeof sessions !== 'object' || sessions === null || Array.isArray(sessions)) return;
  const record = sessions as Record<string, unknown>;
  if (!(fold.oldId in record)) return;
  const { [fold.oldId]: moved, ...rest } = record;
  await writeAtomically(
    file,
    JSON.stringify({ ...rest, [fold.newId]: rest[fold.newId] ?? moved }, null, 2)
  );
}

/** Point the chat bindings that name the old id at the new one. */
async function foldBindings(relayDir: string, fold: FoldedAgentId): Promise<void> {
  const file = path.join(relayDir, 'bindings.json');
  const store = (await readJson(file)) as { bindings?: unknown } | undefined;
  if (!store || !Array.isArray(store.bindings)) return;
  let changed = false;
  const bindings = store.bindings.map((binding: unknown) => {
    const b = binding as { agentId?: unknown } | null;
    if (b?.agentId !== fold.oldId) return binding;
    changed = true;
    return { ...b, agentId: fold.newId };
  });
  if (changed) await writeAtomically(file, JSON.stringify({ ...store, bindings }, null, 2));
}

/**
 * The files outside the database that name an agent by id, and what the disk
 * half does with each. A test walks this list.
 */
export const AGENT_ID_FILES = {
  'agent.json': 'written back with the folded id, and the old one under localNames',
  'relay/mailboxes/<subject>': 'mail moved to the folded subject, the old mailbox removed',
  'relay/access-rules.json': 'rules naming the old subject point at the folded one',
  'relay/agent-sessions.json': "the agent's Relay session moves to the folded id",
  'relay/bindings.json': 'chat bindings naming the old id point at the folded one',
  'config.json folder approvals':
    'lapse: keyed by id and digesting the agent file, so it asks again',
} as const;

/**
 * Put right every file that still names an old agent id. Never throws.
 *
 * @param _refs - The server's live references, taken like every startup step's.
 * @param input.db - The database, for the audit entries and the agents.
 * @param input.relayDir - Relay's data directory.
 * @param input.activity - Where each written-back agent file gets its line.
 */
export async function finishAgentIdFoldOnBoot(
  _refs: ServerRefs,
  input: { db: Db; relayDir: string; activity: Pick<ActivityService, 'emit'> }
): Promise<void> {
  const folds = new Map<string, FoldedAgentId>();
  for (const fold of foldsOnRecord(input.db)) folds.set(fold.oldId, fold);
  const agents = input.db.$client.prepare('SELECT project_path AS path FROM agents').all() as {
    path: string;
  }[];
  const onAgentIdSet = recordAgentIdSet(input.activity);
  for (const { path: projectPath } of agents) {
    const manifest = await readManifest(projectPath, logger);
    const oldId = manifest?.localNames?.[0];
    if (!manifest || oldId === undefined) continue;
    folds.set(oldId, { oldId, newId: manifest.id });
    await writeBackFoldedId(manifest, projectPath, { logger, onAgentIdSet });
  }
  for (const fold of folds.values()) {
    try {
      await moveMailboxes(path.join(input.relayDir, 'mailboxes'), fold);
      await foldAccessRules(input.relayDir, fold);
      await foldAgentSessions(input.relayDir, fold);
      await foldBindings(input.relayDir, fold);
    } catch (err) {
      logger.warn(
        '[Relay] could not move what an old agent id still names; tried again next boot',
        {
          event: 'mesh.identity.fold_disk_failed',
          agentId: fold.newId,
          err: err instanceof Error ? err.message : String(err),
        }
      );
    }
  }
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
