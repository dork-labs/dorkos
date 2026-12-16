/**
 * The Activity line for a secret file that appeared between two renders of
 * one Codex chat's macOS profile (DOR-4358).
 *
 * On macOS the profile names each secret file exactly (`expand-deep-globs.ts`)
 * and renders again on every turn. A file that appears between renders is
 * named exactly from the next render on; this line records that it appeared.
 * Names only: the path, never what the file holds.
 *
 * The line is an `activity` record on the turn port's facts sink, by the Codex
 * runtime and DorkOS, with no run or chat of its own: the chat rides in its
 * metadata, as the line has always carried it. The space side writes the row
 * (`runs/records/`), so this computer code imports no Activity writer.
 *
 * A base counts only when it was named exactly at the last render too: a base
 * that kept its globs then covered every file in it, so nothing new was open.
 * The first render of a chat only remembers. Kept in memory for the most
 * recent {@link MAX_REMEMBERED_CHATS} chats; a restart starts each one fresh.
 *
 * @module services/runtimes/codex/policy/secret-file-activity
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import { recordProducer } from '../../../core/record-producer/record-producer.js';

/** How many chats' last renders are remembered. */
const MAX_REMEMBERED_CHATS = 500;
/** The most paths one line carries. */
const MAX_LISTED_FILES = 20;
/** The most characters the listed paths take as JSON: a record's metadata value holds no more. */
const MAX_LISTED_CHARS = 4_000;

const report = recordProducer('codex-secret-files', ['activity']);

/** Per chat, per base: the exact keys of its last render. */
const lastRender = new Map<string, Map<string, ReadonlySet<string>>>();

/**
 * Forget every remembered render (tests).
 *
 * @internal Exported for testing.
 */
export function forgetSecretFileRenders(): void {
  lastRender.clear();
}

/**
 * The first paths, at most {@link MAX_LISTED_FILES}, that fit in a record's
 * metadata. One path always stays: this runs on macOS only, where a path is at
 * most 1,024 bytes, so one path also fits the record's summary and metadata.
 */
function listed(files: readonly string[]): string[] {
  const out = files.slice(0, MAX_LISTED_FILES);
  while (out.length > 1 && JSON.stringify(out).length > MAX_LISTED_CHARS) out.pop();
  return out;
}

/** The `activity` record for new secret files, sorted, by the Codex runtime and DorkOS. */
function secretFileRecord(
  sessionId: string,
  files: readonly string[]
): ComputerRecordOf<'activity'> {
  return {
    kind: 'activity',
    actor: { kind: 'runtime', runtime: 'codex' },
    at: Date.now(),
    by: 'dorkos',
    category: 'system',
    eventType: 'codex_secret_file.appeared',
    resourceType: 'file',
    resourceId: files[0]!,
    summary:
      files.length === 1
        ? `A secret file appeared after the last Codex turn started: ${files[0]}. It's protected now.`
        : `${files.length} secret files appeared after the last Codex turn started. They're protected now.`,
    metadata: { sessionId, files: listed(files) },
  };
}

/**
 * Compare one render's exact secret rules with the chat's last render, and
 * report one line when a base named exactly both times gained a file.
 *
 * @param sessionId - The DorkOS chat.
 * @param exact - Each base named exactly in this render, with its keys.
 * @returns The new files, sorted; empty when there are none.
 */
export function noteRenderedSecrets(
  sessionId: string,
  exact: ReadonlyMap<string, ReadonlySet<string>>
): string[] {
  const before = lastRender.get(sessionId);
  lastRender.delete(sessionId);
  lastRender.set(sessionId, new Map(exact));
  if (lastRender.size > MAX_REMEMBERED_CHATS) {
    lastRender.delete(lastRender.keys().next().value!);
  }
  if (before === undefined) return [];
  // A file inside two bases (the chat's folder under the home) is said once.
  const earlier = new Set<string>();
  for (const base of exact.keys()) for (const key of before.get(base) ?? []) earlier.add(key);
  const fresh = new Set<string>();
  for (const [base, keys] of exact) {
    if (!before.has(base)) continue;
    for (const key of keys) if (!earlier.has(key)) fresh.add(key);
  }
  const files = [...fresh].sort();
  if (files.length === 0) return files;
  const record = secretFileRecord(sessionId, files);
  // Recording is never worth a turn: a writer that throws is logged, never raised.
  try {
    report(record);
  } catch (error) {
    logger.warn('[codex] a new secret file could not be recorded', {
      producer: 'codex-secret-files',
      kind: record.kind,
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return files;
}
