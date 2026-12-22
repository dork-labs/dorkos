/**
 * Every write to the owner's trusted sources (spec `fewer-asks` §7.2): add one, remove one, and
 * put one back for an Undo. The list lives in `config.json` under `permissions.trustedSources`;
 * `trusted-sources.ts` (the check) only reads it.
 *
 * Who may call it is decided at the route (`routes/permissions.ts`, the person bars every
 * permission write clears); nothing an agent reaches writes here. The generic config doors refuse
 * the whole `permissions` section, and the file and shell guards refuse `config.json`.
 *
 * Each change is ONE `permission.changed` history line with an Undo, through the same history the
 * rest of the permissions use, and ONE audit row. A list that already says so writes neither.
 *
 * @module services/core/permissions/trusted-source-writes
 */
import { randomBytes } from 'node:crypto';
import {
  MAX_TRUSTED_SOURCES,
  TRUSTED_CODE_HOSTS,
  TrustedSourceSchema,
  trustedSourcePlaceKey,
  type NewTrustedSource,
  type PermissionChange,
  type PermissionSurface,
  type PermissionUndoSkip,
  type TrustedSource,
} from '@dorkos/shared/permissions';

import type { ActivityService } from '../../record/activity/activity-service.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { recordPermissionChange, type PermissionWriter } from './permission-history.js';
import { PermissionError } from './permission-values.js';

/** The value a `trusted-source` change records for "on the list". */
export const TRUSTED = 'trusted';

/** Reads and writes the stored list. */
export interface TrustedSourceStore {
  /** The stored list, as the file holds it. */
  read: () => readonly unknown[];
  /** Replace the stored list. */
  write: (next: TrustedSource[]) => void;
}

/** A store over `config.json`'s `permissions` section, keeping every other field as it is. */
export function configTrustedSourceStore(config: {
  get: (key: 'permissions') => { trustedSources?: readonly unknown[] } | undefined;
  set: (key: 'permissions', value: never) => void;
}): TrustedSourceStore {
  return {
    read: () => config.get('permissions')?.trustedSources ?? [],
    write: (next) => {
      config.set('permissions', { ...config.get('permissions'), trustedSources: next } as never);
    },
  };
}

/** Everything the writes read and write through. */
export interface TrustedSourceWriteDeps {
  store: TrustedSourceStore;
  /** The Activity writer the permission history uses. */
  activity?: Pick<ActivityService, 'emit'>;
  /** Where each change's audit row goes (`recordAudit` at boot). */
  audit?: (input: RecordAuditInput) => unknown;
}

let deps: TrustedSourceWriteDeps | undefined;

/**
 * Set the store, history and audit writers. Called once at boot; `undefined` (tests) makes the
 * list read as empty and refuses every write.
 *
 * @param next - The writers.
 */
export function setTrustedSourceWrites(next: TrustedSourceWriteDeps | undefined): void {
  deps = next;
}

/** One write at a time, so two adds never both read the list before either writes it. */
let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function needDeps(): TrustedSourceWriteDeps {
  if (!deps) throw new Error('trusted sources are not set up');
  return deps;
}

/**
 * The stored list, every entry checked against its shape; one that no longer fits (a hand edit)
 * is dropped from what is answered, and from the next write.
 */
export function listTrustedSources(): TrustedSource[] {
  if (!deps) return [];
  return deps.store.read().flatMap((raw) => {
    const parsed = TrustedSourceSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

/** A fresh entry id. */
function newId(): string {
  return `ts_${randomBytes(10).toString('hex')}`;
}

/** How an entry reads in the audit row's summary. */
function placeWords(entry: NewTrustedSource): string {
  switch (entry.kind) {
    case 'connection':
      return entry.toolkit ? `a ${entry.toolkit} connection` : 'a connection';
    case 'host':
      return entry.path ? `${entry.host}/${entry.path}` : entry.host;
    case 'mcp-server':
      return `the ${entry.server} server`;
    case 'local-path':
      return 'a folder on this computer';
  }
}

/** An entry as an audit row names it: its id, kind and the name it matches by, never a path. */
function auditFields(entry: TrustedSource): Record<string, string> {
  const name =
    entry.kind === 'connection'
      ? entry.connectionId
      : entry.kind === 'host'
        ? entry.path
          ? `${entry.host}/${entry.path}`
          : entry.host
        : entry.kind === 'mcp-server'
          ? entry.server
          : undefined;
  return { id: entry.id, kind: entry.kind, ...(name !== undefined ? { name } : {}) };
}

/** Write one audit row for one change. */
function audit(entry: TrustedSource, added: boolean, undo: boolean): void {
  const named = auditFields(entry);
  deps?.audit?.({
    action: added ? 'permissions.trusted_source_added' : 'permissions.trusted_source_removed',
    operation: added ? 'create' : 'remove',
    target: { type: 'trusted-source', id: entry.id },
    outcome: 'ok',
    change: [{ field: 'trustedSource', before: added ? null : named, after: added ? named : null }],
    summary: `${undo ? 'Undo: ' : ''}${added ? 'Trusted' : 'Stopped trusting'} ${placeWords(entry)}`,
  });
}

/** A recorded change for one entry. */
function changeOf(entry: TrustedSource, added: boolean): PermissionChange {
  return {
    target: { kind: 'default' },
    key: { kind: 'trusted-source', entry },
    before: added ? null : TRUSTED,
    after: added ? TRUSTED : null,
  };
}

/** What a write answers. */
export interface TrustedSourceWriteResult {
  changes: PermissionChange[];
  trustedSources: TrustedSource[];
}

/**
 * Add a trusted source. One already listed for the same place is answered as it is, with no
 * change recorded.
 *
 * @param entry - The place, as a person named it.
 * @param writer - Who is adding it.
 * @param surface - Where they added it.
 */
export function addTrustedSource(
  entry: NewTrustedSource,
  writer: PermissionWriter,
  surface: PermissionSurface = 'settings'
): Promise<TrustedSourceWriteResult> {
  return exclusive(async () => {
    const { store, activity } = needDeps();
    const list = listTrustedSources();
    const key = trustedSourcePlaceKey(entry);
    if (list.some((kept) => trustedSourcePlaceKey(kept) === key)) {
      return { changes: [], trustedSources: list };
    }
    // A server's name alone can't say which server ran (a project can define one by the same
    // name), so an MCP entry would trust whatever took that name. Refused until it can be bound.
    if (entry.kind === 'mcp-server') {
      throw new PermissionError(
        'TRUSTED_SOURCE_NOT_YET',
        'An MCP server cannot be trusted yet. Trust a connection, a host or a folder.',
        400
      );
    }
    // A path narrows only a code host, where a read can name its repo; anywhere else it would
    // never match, and the list would say a source is trusted that never is.
    if (
      entry.kind === 'host' &&
      entry.path !== undefined &&
      !TRUSTED_CODE_HOSTS.includes(entry.host)
    ) {
      throw new PermissionError(
        'TRUSTED_SOURCE_NEVER_MATCHES',
        'A path only narrows a code host. Trust the host instead.',
        400
      );
    }
    if (list.length >= MAX_TRUSTED_SOURCES) {
      throw new PermissionError(
        'TOO_MANY_TRUSTED_SOURCES',
        `At most ${MAX_TRUSTED_SOURCES} trusted sources. Remove one first.`,
        409
      );
    }
    const stored = TrustedSourceSchema.parse({
      ...entry,
      id: newId(),
      addedAt: new Date().toISOString(),
    });
    const next = [...list, stored];
    store.write(next);
    const changes = [changeOf(stored, true)];
    audit(stored, true, false);
    await recordPermissionChange(activity, { changes, surface, writer });
    return { changes, trustedSources: next };
  });
}

/**
 * Remove a trusted source by its id.
 *
 * @param id - The entry's id.
 * @param writer - Who is removing it.
 * @param surface - Where they removed it.
 */
export function removeTrustedSource(
  id: string,
  writer: PermissionWriter,
  surface: PermissionSurface = 'settings'
): Promise<TrustedSourceWriteResult> {
  return exclusive(async () => {
    const { store, activity } = needDeps();
    const list = listTrustedSources();
    const entry = list.find((kept) => kept.id === id);
    if (!entry) {
      throw new PermissionError(
        'UNKNOWN_TRUSTED_SOURCE',
        'That source is not on the trusted list.',
        404
      );
    }
    const next = list.filter((kept) => kept.id !== id);
    store.write(next);
    const changes = [changeOf(entry, false)];
    audit(entry, false, false);
    await recordPermissionChange(activity, { changes, surface, writer });
    return { changes, trustedSources: next };
  });
}

/**
 * Whether an entry is on the list now, for an Undo's compare-and-set: `'trusted'` when an entry
 * with its id is, `null` when not.
 *
 * @param entry - The recorded entry.
 */
export function trustedSourceNow(entry: TrustedSource): typeof TRUSTED | null {
  return listTrustedSources().some((kept) => kept.id === entry.id) ? TRUSTED : null;
}

/**
 * Set entries back to what each change recorded as `before`, for an Undo: a removal's entry goes
 * back whole, an add's comes off. The Undo records the history line; each entry it moves writes
 * its own audit row. Synchronous within the Undo, which already holds the permission writes.
 *
 * @param changes - The `trusted-source` changes to set back, already checked by the Undo.
 * @returns What the Undo made (current → restored), and what it left.
 */
export function setTrustedSourcesBack(changes: readonly PermissionChange[]): {
  made: PermissionChange[];
  skipped: PermissionUndoSkip[];
} {
  const made: PermissionChange[] = [];
  const skipped: PermissionUndoSkip[] = [];
  const wanted = changes.filter((change) => change.key.kind === 'trusted-source');
  if (wanted.length === 0) return { made, skipped };
  if (!deps) {
    for (const change of wanted) skipped.push({ change, current: null, reason: 'gone' });
    return { made, skipped };
  }
  let list = listTrustedSources();
  for (const change of wanted) {
    if (change.key.kind !== 'trusted-source') continue;
    const { entry } = change.key;
    const listed = list.some((kept) => kept.id === entry.id);
    const putBack = change.before === TRUSTED;
    if (putBack === listed) continue;
    if (putBack) {
      const key = trustedSourcePlaceKey(entry);
      // The same place added again since under a new id: nothing to put back.
      if (list.some((kept) => trustedSourcePlaceKey(kept) === key)) {
        skipped.push({ change, current: null, reason: 'changed-since' });
        continue;
      }
      if (list.length >= MAX_TRUSTED_SOURCES) {
        skipped.push({ change, current: null, reason: 'changed-since' });
        continue;
      }
      list = [...list, entry];
    } else {
      list = list.filter((kept) => kept.id !== entry.id);
    }
    made.push({ ...change, before: listed ? TRUSTED : null, after: change.before });
  }
  if (made.length === 0) return { made, skipped };
  deps.store.write(list);
  for (const change of made) {
    if (change.key.kind === 'trusted-source')
      audit(change.key.entry, change.after === TRUSTED, true);
  }
  return { made, skipped };
}
