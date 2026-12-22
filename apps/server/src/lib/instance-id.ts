/**
 * Stable anonymous identifier for this DorkOS installation.
 *
 * A single random UUID stored as one line of text in
 * `<dorkHome>/telemetry-install-id`. It identifies a single DorkOS
 * installation, not a user. It names this computer's connections, the owner in
 * the audit log, and the provenance host hash.
 *
 * It is never sent as a usage-data id. Every usage-data channel sends the
 * separate id in `lib/identity/telemetry-id.ts` (DOR-5010), which "Forget this install"
 * can change; this one cannot. That id is seeded from this one once, so usage
 * data sent before the split keeps one id.
 *
 * The file name is kept as `telemetry-install-id` for backward compatibility:
 * marketplace install telemetry created it first.
 *
 * **The file now also carries agent identity, so it must never be reset.** An
 * agent whose file names an id that is not a ULID gets one folded from this id
 * (DOR-5604, `lib/identity/agent-id-fold.ts`): a new install id would fold the
 * same file to a different agent. The fold reads it with
 * {@link readInstanceId}, which never makes one.
 *
 * @module lib/instance-id
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/** File name (under dorkHome) holding the anonymous per-install UUID. */
export const INSTANCE_ID_FILENAME = 'telemetry-install-id';

/**
 * Read the per-install UUID from disk, generating and persisting a new one on
 * first call.
 *
 * The id is **not** tied to the user — it identifies a single DorkOS
 * installation. Never sent as a usage-data id; that is
 * `getOrCreateTelemetryId` in `lib/identity/telemetry-id.ts`.
 *
 * @param dorkHome - The resolved dorkHome path. Must be a real directory or a
 * path the server has permission to create.
 */
export async function getOrCreateInstanceId(dorkHome: string): Promise<string> {
  const filePath = path.join(dorkHome, INSTANCE_ID_FILENAME);
  const read = async () => {
    try {
      return (await fs.readFile(filePath, 'utf8')).trim() || undefined;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
    }
  };
  const existing = await read();
  if (existing) return existing;
  // Made only when the file is missing, never over one that is there but empty or
  // unreadable, and never while the agent id fold forbids it (DOR-5604): this id
  // also salts agent ids, so a new one would give an agent another id.
  if (existing === null && creationAllowed) {
    const id = randomUUID();
    await fs.mkdir(dorkHome, { recursive: true });
    try {
      await fs.writeFile(filePath, id, { encoding: 'utf8', flag: 'wx' });
      return id;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const raced = await read();
      if (raced) return raced;
    }
  }
  // An id for this run only, written nowhere.
  return (processOnlyId ??= randomUUID());
}

let creationAllowed = true;
let unusable = false;
let processOnlyId: string | undefined;

/**
 * Stop {@link getOrCreateInstanceId} making the file for the rest of this run:
 * the agent id fold calls it whenever an agent was folded with this install's
 * id, so a file that goes missing while the server runs is never written
 * afresh with a different salt (DOR-5604, DOR-5632).
 */
export function forbidInstanceIdCreation(): void {
  creationAllowed = false;
}

/**
 * Mark this run's id unusable, and make no new one: the agent id fold calls it
 * when agents were folded with an id that is now missing, unreadable, or not
 * the one they were folded with (DOR-5604, DOR-5632).
 */
export function markInstanceIdUnusable(): void {
  creationAllowed = false;
  unusable = true;
}

/**
 * Whether this run has no usable id: it is missing, can't be read or is not
 * the one agents were folded with, and none could be made, so the agent id
 * fold is off and connections owned by the id are paused (DOR-5604).
 */
export function instanceIdUnusable(): boolean {
  return unusable;
}

/**
 * Write a new id over a file that is empty or unreadable, or make a missing
 * one: the repair the agent id fold runs at boot, and only while no agent has
 * been folded from the old id, so a new id moves nobody (DOR-5604). A file
 * that still can't be made (a folder in its place, say) marks the id unusable.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @returns The id now on disk, or `undefined` when none could be written.
 */
export async function repairInstanceId(dorkHome: string): Promise<string | undefined> {
  const found = await readInstanceId(dorkHome);
  if (found) return found;
  const filePath = path.join(dorkHome, INSTANCE_ID_FILENAME);
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    await fs.mkdir(dorkHome, { recursive: true });
    await fs.writeFile(tmp, randomUUID(), 'utf8');
    await fs.rename(tmp, filePath);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
  const written = await readInstanceId(dorkHome);
  if (!written) unusable = true;
  return written;
}

/**
 * Read the per-install UUID without ever making one: the agent id fold's salt
 * (DOR-5604), which must stay the same for the life of the install.
 *
 * @param dorkHome - The resolved dorkHome path.
 * @returns The id, or `undefined` when the file is missing, empty or unreadable.
 */
export async function readInstanceId(dorkHome: string): Promise<string | undefined> {
  try {
    const trimmed = (await fs.readFile(path.join(dorkHome, INSTANCE_ID_FILENAME), 'utf8')).trim();
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Let {@link getOrCreateInstanceId} make the file again, and forget this run's id. For tests only.
 *
 * @internal Exported for testing.
 */
export function resetInstanceIdCreationForTests(): void {
  creationAllowed = true;
  unusable = false;
  processOnlyId = undefined;
}
