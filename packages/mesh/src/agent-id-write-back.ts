/**
 * Write a folded agent id back to its `agent.json`, once (DOR-5604).
 *
 * Reading a file whose id is not a ULID already gives every reader the folded
 * id (`foldManifestIdentity`), so this write is not what makes the id safe: it
 * makes the file say what DorkOS reads in it, because the file is the source of
 * truth (ADR-0043) and the only carrier of the id to another computer. It is
 * written even when git tracks the file, with one line in the agent's activity
 * saying why.
 *
 * The write edits the file's text ({@link patchRawJson}): it sets `id`, records
 * the old one in `localNames`, and sets the face the app showed only when the
 * file has none it can read. Every other key, a mistyped setting included, and every other
 * byte stay as the person wrote them.
 *
 * @module mesh/agent-id-write-back
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { foldAgentId } from '@dorkos/shared/agent-id-fold';
import { DORK_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { MANIFEST_DIR, MANIFEST_FILE } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { patchRawJson, type RawJsonPatch } from './raw-json-patch.js';

/** An agent whose `agent.json` now holds its folded id. */
export interface AgentIdSet {
  /** The folded id, now in the file. */
  readonly id: string;
  /** The id the file held before. */
  readonly oldId: string;
  /** The agent's name. */
  readonly name: string;
  /** The agent's directory. */
  readonly projectPath: string;
}

/** What the write-back needs from its host. */
export interface AgentIdWriteBackDeps {
  logger: import('@dorkos/shared/logger').Logger;
  /** Hears each agent whose file was written, for its activity line. */
  onAgentIdSet?: (fact: AgentIdSet) => void;
}

/**
 * Patch the file at `file` in place, atomically: a temporary file beside it,
 * then a rename, so a crash leaves the old file whole.
 *
 * @param file - The JSON file.
 * @param patch - What to change.
 * @returns Whether the file changed.
 */
export async function patchJsonFile(file: string, patch: RawJsonPatch): Promise<boolean> {
  const before = await fs.readFile(file, 'utf-8');
  const after = patchRawJson(before, patch);
  if (after === before) return false;
  JSON.parse(after);
  const temporary = path.join(path.dirname(file), `.agent-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, after, 'utf-8');
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return true;
}

/** The file's raw top-level object, or `undefined` when it cannot be read as one. */
async function rawManifest(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(file, 'utf-8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const present = (value: unknown) => typeof value === 'string' && value.length > 0;

/**
 * Write the folded id back when the file still holds the old one. Safe to
 * repeat: once written, the file holds the folded id and this does nothing. A
 * failed write is logged and tried again the next time the agent is registered
 * or the server starts; readers keep folding meanwhile.
 *
 * @param manifest - The manifest as read from `projectPath`, so already folded.
 * @param projectPath - The agent's directory.
 * @param deps - The logger and who hears about the write.
 * @returns Whether the file was written.
 */
export async function writeBackFoldedId(
  manifest: AgentManifest,
  projectPath: string,
  deps: AgentIdWriteBackDeps
): Promise<boolean> {
  const file = path.join(projectPath, MANIFEST_DIR, MANIFEST_FILE);
  const raw = await rawManifest(file);
  const oldId = raw?.id;
  if (typeof oldId !== 'string' || oldId === manifest.id || foldAgentId(oldId) !== manifest.id) {
    return false;
  }
  const keepName = DORK_ID_PATTERN.test(oldId);
  const patch: RawJsonPatch = {
    set: {
      id: manifest.id,
      ...(keepName || 'localNames' in raw! ? { localNames: keepName ? [oldId] : [] } : {}),
      // A face that is missing, empty or not text (`null`) is set, never left: the
      // file must stay one the schema reads.
      ...(present(raw!.color) ? {} : { color: manifest.color }),
      ...(present(raw!.icon) ? {} : { icon: manifest.icon }),
    },
    addAfter: 'id',
  };
  try {
    await patchJsonFile(file, patch);
  } catch (err) {
    deps.logger.warn('[mesh] could not write a folded agent id back to its file', {
      event: 'mesh.identity.fold_write_failed',
      agentId: manifest.id,
      projectPath,
      err,
    });
    return false;
  }
  deps.logger.info('[mesh] wrote a folded agent id back to its file', {
    event: 'mesh.identity.fold_written',
    agentId: manifest.id,
    projectPath,
  });
  try {
    deps.onAgentIdSet?.({ id: manifest.id, oldId, name: manifest.name, projectPath });
  } catch (err) {
    deps.logger.warn('[mesh] an agent-id-set callback threw', { agentId: manifest.id, err });
  }
  return true;
}
