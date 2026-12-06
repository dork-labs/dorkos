/**
 * The folds the boot step recorded, read back from the audit log (DOR-5632).
 *
 * Each fold writes one `agent.id_folded` entry, old id to new, in the same
 * transaction that moves the agent's rows. Those pairs need no install id, so
 * an old name in a record still names its agent on a start where the fold
 * itself is off (M1). Because the pairs now decide which records apply to which
 * agent, only the fold's own count (Security's rulings):
 *
 * - **P1.** An entry counts only when the boot step wrote it (its fixed actor,
 *   source, operation and target), its old id is not a ULID, its new id has the
 *   zero time part, and, when the install id is readable, the new id is the one
 *   derived from it. Any other entry is ignored, and logged once. An entry that
 *   passes every check but the last says the install id is not the one the
 *   agents were folded with: that id is unusable, and every pair is read as
 *   unchecked.
 * - **P2.** Two pairs for one old id with different new ids, or two old ids for
 *   one new id, are a conflict: no fold makes either. Neither applies to grant
 *   anything, both agents are held, and the person is told. Nothing is chosen.
 *   What is filed under a disputed old name still limits every agent the pairs
 *   give it, so a limit there keeps binding both.
 * - **P3.** A pair checked against the install id is `verified`. One that is,
 *   or whose recorded folder is the agent's own folder now, is `trusted`. Only
 *   a trusted pair carries what grants an agent something.
 *
 * @module startup/steps/boot-upgrades/agent-id-fold/recorded-folds
 */
import { auditEvents, eq, type Db } from '@dorkos/db';
import {
  FOLDED_AGENT_ID_PREFIX,
  installRecordedFolds,
  keepLiveOldNames,
  type DisputedAgentName,
} from '@dorkos/shared/agent-id-fold';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { logger } from '../../../../lib/logger.js';
import { deriveFoldedAgentId } from '../../../../lib/identity/agent-id-fold.js';
import { SYSTEM_ACCOUNT_ID } from '../../../../services/record/audit/account-ids.js';
import { noteAgentIdFoldConflict } from '../../../../services/notifications/emitters/install-id-missing.js';
import type { FoldedAgentId } from './types.js';

/** The audit action each fold writes, and the record the disk half reads. */
export const AGENT_ID_FOLDED_ACTION = 'agent.id_folded';

/** The actor every fold entry is written with, and the only one read back (P1). */
export const AGENT_ID_FOLD_ACTOR = {
  accountId: SYSTEM_ACCOUNT_ID,
  kind: 'system',
  name: 'DorkOS',
} as const;

/** One fold the audit log holds, as the boot step checked it. */
export interface RecordedFold extends FoldedAgentId {
  /** The agent's folder when it was folded (S-C); absent on an entry from before. */
  readonly path?: string;
  /** Its new id is the one this install's id derives (P1). */
  readonly verified: boolean;
  /** Verified, or its recorded folder is its agent's folder now (P3). */
  readonly trusted: boolean;
}

/** What the audit log holds, checked. */
export interface RecordedFolds {
  /** The folds that apply. */
  readonly folds: RecordedFold[];
  /** The agents two pairs disagree about (P2): held, and the person told. */
  readonly held: string[];
  /** The folders of the agents two pairs disagree about, recorded and current. */
  readonly heldFolders: string[];
  /**
   * Each old name two pairs disagree about, with every id they give it: what is
   * filed under it still limits each of those agents, and grants neither (P2).
   */
  readonly disputed: DisputedAgentName[];
  /**
   * The install id is readable but is not the one these agents were folded
   * with (P1): the fold stays off, and every pair is read as unchecked.
   */
  readonly installIdMismatch: boolean;
}

/** An `agent.id_folded` entry's own fields, before any check. */
interface Entry {
  oldId: string;
  newId: string;
  path?: string;
}

/** Why an entry is not the fold's own; `mismatch` when only the install id disagrees. */
interface Refusal {
  why: string;
  mismatch?: Entry;
}

/** The ignored entries already logged this run, so a boot says each once. */
const logged = new Set<string>();

/**
 * The entry's pair when it is the fold's own (P1), else why it is not. The
 * install id is checked only when it is readable, and last.
 */
function refusal(
  row: typeof auditEvents.$inferSelect,
  installId: string | undefined
): Refusal | Entry {
  if (
    row.actorId !== AGENT_ID_FOLD_ACTOR.accountId ||
    row.actorKind !== AGENT_ID_FOLD_ACTOR.kind ||
    row.actorName !== AGENT_ID_FOLD_ACTOR.name ||
    row.source !== JSON.stringify({ surface: 'system' }) ||
    row.operation !== 'modify' ||
    row.targetType !== 'agent'
  ) {
    return { why: 'not written by the boot fold' };
  }
  let change: unknown;
  try {
    change = JSON.parse(row.change ?? '[]');
  } catch {
    return { why: 'its change does not parse' };
  }
  const list = Array.isArray(change) ? (change as Record<string, unknown>[]) : [];
  const [first] = list;
  const oldId = first?.field === 'id' ? first.before : undefined;
  const newId = first?.field === 'id' ? first.after : undefined;
  if (typeof oldId !== 'string' || typeof newId !== 'string') return { why: 'no id change' };
  if (row.targetId !== newId) return { why: 'its target is another agent' };
  if (AGENT_ID_PATTERN.test(oldId)) return { why: 'its old id is a ULID' };
  if (!AGENT_ID_PATTERN.test(newId) || !newId.startsWith(FOLDED_AGENT_ID_PREFIX)) {
    return { why: 'its new id is not a folded id' };
  }
  const path = list.find((entry) => entry.field === 'projectPath')?.after;
  const entry = { oldId, newId, ...(typeof path === 'string' ? { path } : {}) };
  if (installId !== undefined && deriveFoldedAgentId(installId, oldId) !== newId) {
    return { why: "its new id is not this install id's fold of the old one", mismatch: entry };
  }
  return entry;
}

/** Say once per run why an entry is ignored. */
function logIgnored(auditId: string, why: string): void {
  if (logged.has(`${auditId} ${why}`)) return;
  logged.add(`${auditId} ${why}`);
  logger.warn('[Mesh] Ignored an agent id fold entry that failed a check', {
    event: 'mesh.identity.fold_entry_ignored',
    auditId,
    why,
  });
}

/**
 * Every fold the audit log holds that the boot step wrote, checked (P1) and
 * with every conflict held (P2). Never throws on an entry: one it cannot use
 * is logged and skipped.
 *
 * @param db - The database.
 * @param installId - This install's id, when it is readable.
 */
export function readRecordedFolds(db: Db, installId: string | undefined): RecordedFolds {
  const rows = db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.action, AGENT_ID_FOLDED_ACTION))
    .all();
  const entries: Entry[] = [];
  let installIdMismatch = false;
  for (const row of rows) {
    const checked = refusal(row, installId);
    if ('why' in checked) {
      if (checked.mismatch) {
        // The fold's own entry, folded with another id than the one on disk now.
        installIdMismatch = true;
        entries.push(checked.mismatch);
      } else {
        logIgnored(row.id, checked.why);
      }
      continue;
    }
    entries.push(checked);
  }
  if (installIdMismatch && !logged.has('install-id-mismatch')) {
    logged.add('install-id-mismatch');
    logger.warn(
      '[Mesh] The install id is not the one agents were folded with; agent ids are not folded',
      { event: 'mesh.identity.install_id_mismatch' }
    );
  }
  const conflicted = conflicts(entries);
  const held = new Set<string>();
  for (const entry of entries) {
    if (!conflicted.has(entry)) continue;
    held.add(entry.newId);
    held.add(entry.oldId);
  }
  if (held.size > 0 && !logged.has('fold-conflict')) {
    logged.add('fold-conflict');
    logger.warn('[Mesh] Two agent id fold entries disagree; both agents are held', {
      event: 'mesh.identity.fold_conflict',
      agentIds: [...held],
    });
  }
  const homes = new Map(
    (
      db.$client.prepare('SELECT id, project_path AS path FROM agents').all() as {
        id: string;
        path: string;
      }[]
    ).map((agent) => [agent.id, agent.path])
  );
  const heldFolders = new Set<string>();
  const disputed = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!conflicted.has(entry)) continue;
    if (entry.path !== undefined) heldFolders.add(entry.path);
    disputed.set(entry.oldId, (disputed.get(entry.oldId) ?? new Set()).add(entry.newId));
  }
  for (const id of held) {
    const home = homes.get(id);
    if (home !== undefined) heldFolders.add(home);
  }
  const folds = new Map<string, RecordedFold>();
  for (const entry of entries) {
    if (conflicted.has(entry)) continue;
    const verified = installId !== undefined && !installIdMismatch;
    const trusted = verified || (entry.path !== undefined && homes.get(entry.newId) === entry.path);
    const seen = folds.get(entry.oldId);
    // The same pair twice (a folder moved between two folds) counts once, and
    // is trusted when either entry is.
    folds.set(entry.oldId, { ...entry, verified, trusted: trusted || seen?.trusted === true });
  }
  return {
    folds: [...folds.values()],
    held: [...held],
    heldFolders: [...heldFolders],
    disputed: [...disputed].map(([oldId, newIds]) => ({ oldId, newIds: [...newIds] })),
    installIdMismatch,
  };
}

/** The entries two pairs disagree about (P2). */
function conflicts(entries: Entry[]): Set<Entry> {
  const out = new Set<Entry>();
  const byOld = new Map<string, Entry[]>();
  const byNew = new Map<string, Entry[]>();
  for (const entry of entries) {
    byOld.set(entry.oldId, [...(byOld.get(entry.oldId) ?? []), entry]);
    byNew.set(entry.newId, [...(byNew.get(entry.newId) ?? []), entry]);
  }
  for (const group of byOld.values()) {
    if (new Set(group.map((entry) => entry.newId)).size > 1) for (const e of group) out.add(e);
  }
  // Two old ids never fold to one new id, whatever folder each names.
  for (const group of byNew.values()) {
    if (new Set(group.map((entry) => entry.oldId)).size > 1) for (const e of group) out.add(e);
  }
  return out;
}

/**
 * Read the recorded folds and install them, so every old-name lookup holds
 * with or without the install id; mark every agent still under an old name as
 * that name's owner (N-a); and note a conflict for the person.
 *
 * @param db - The database.
 * @param installId - This install's id, when it is readable.
 * @returns What was read.
 */
export function loadRecordedFolds(db: Db, installId: string | undefined): RecordedFolds {
  const recorded = readRecordedFolds(db, installId);
  installRecordedFolds(recorded.folds, recorded.disputed);
  const ids = db.$client.prepare('SELECT id FROM agents').all() as { id: string }[];
  keepLiveOldNames(ids.map((row) => row.id).filter((id) => !AGENT_ID_PATTERN.test(id)));
  if (recorded.held.length > 0) noteAgentIdFoldConflict(recorded.heldFolders);
  return recorded;
}
