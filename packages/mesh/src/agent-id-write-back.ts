/**
 * Write a folded agent id back to its `agent.json`, once (DOR-5604).
 *
 * Reading a file whose id is not a ULID already gives every reader the folded
 * id (`foldManifestIdentity`), so this write is not what makes the id safe: it
 * makes the file say what DorkOS reads in it, because the file is the source of
 * truth (ADR-0043) and the only carrier of the id to another computer. It is
 * written even when git tracks the file: one changed line, once, with one line
 * in the agent's activity saying why.
 *
 * @module mesh/agent-id-write-back
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { foldAgentId } from '@dorkos/shared/agent-id-fold';
import { MANIFEST_DIR, MANIFEST_FILE, writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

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

/** The id the file at `projectPath` holds as written, or `undefined`. */
async function idOnDisk(projectPath: string): Promise<string | undefined> {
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
 * Write `manifest` (as read, so already folded) back when its file still holds
 * the old id. Safe to repeat: once written, the file holds the folded id and
 * this does nothing. A failed write is logged and tried again the next time the
 * agent is registered or the server starts; readers keep folding meanwhile.
 *
 * @param manifest - The manifest as read from `projectPath`.
 * @param projectPath - The agent's directory.
 * @param deps - The logger and who hears about the write.
 * @returns Whether the file was written.
 */
export async function writeBackFoldedId(
  manifest: AgentManifest,
  projectPath: string,
  deps: AgentIdWriteBackDeps
): Promise<boolean> {
  const oldId = await idOnDisk(projectPath);
  if (oldId === undefined || oldId === manifest.id || foldAgentId(oldId) !== manifest.id) {
    return false;
  }
  try {
    await writeManifest(projectPath, manifest);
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
