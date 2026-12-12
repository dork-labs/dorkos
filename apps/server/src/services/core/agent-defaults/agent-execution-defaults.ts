/**
 * An agent's saved execution defaults: the space-side home of the reader (spec
 * `turns-survive-restarts` §3.4.1, T17c). It reads the agent's own settings and
 * no runtime: a pure move out of `session/resolution/resolve-session-defaults.ts`,
 * with the permission reader handed in (the default is the live gate's, which
 * the gate puts in when it loads: a port in the import boundary's sense, so it
 * imports no domain). The type lives in `packages/shared`.
 *
 * @module services/core/agent-defaults/agent-execution-defaults
 */
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { AgentExecutionDefaults } from '@dorkos/shared/agent-execution-defaults';
import { readManifest } from '@dorkos/shared/manifest';

export type { AgentExecutionDefaults };

/** The permission gate's reader of an agent's own permissions. */
export type AgentPermissionsReader = (
  agentPath: string
) => Promise<{ filesAndCommands?: PermissionStop } | undefined>;

/**
 * Thrown while the permission gate's module has not loaded. Fail closed: without
 * the gate's narrowing reader nobody can say what an agent may do, so a turn
 * that starts that early is refused rather than run at the defaults.
 *
 * @internal Exported for testing.
 */
export class PermissionGateNotLoadedError extends Error {
  constructor() {
    super('The permission gate has not loaded yet, so no agent turn can start.');
    this.name = 'PermissionGateNotLoadedError';
  }
}

/** The reader the permission gate puts in at load. Until then, every read is refused. */
let gateReader: AgentPermissionsReader = async () => {
  throw new PermissionGateNotLoadedError();
};

/**
 * Hand this reader the permission gate's own: the one place an arriving agent's
 * unscreened folder settings are narrowed. The gate calls it when its module loads.
 *
 * @param reader - The gate's reader of an agent's own permissions.
 */
export function setAgentPermissionsReader(reader: AgentPermissionsReader): void {
  gateReader = reader;
}

/**
 * Read an agent's execution defaults off its manifest.
 *
 * Tolerant by construction: no directory, no manifest, an unreadable file, or a
 * manifest that names neither field all answer the same "no opinion". A session
 * must always be startable — a manifest problem is a reason to fall through to
 * the server's default, never a reason to refuse the turn. The one refusal is
 * a permission gate that has not loaded: see {@link PermissionGateNotLoadedError}.
 *
 * The values are returned exactly as written, including ones the agent's model
 * may not honor — that is the design's accepted-at-write rule (§3.4): the
 * mismatch is reported to the person as a warning chip, because a model catalog
 * is remote and a runtime can be disconnected while somebody edits.
 *
 * Whether a RUNTIME can honor an effort at all is a different question, and it
 * is not answered here: this function does not know which runtime the session is
 * bound to. {@link resolveSessionDefaults} drops an effort for a runtime that
 * declares `settings.supportsEffort: false`, which is the difference between "we
 * are not sure your model likes this" and "this runtime has no such setting".
 *
 * @param manifestDir - The agent's project directory (the one holding `.dork/`).
 *   Omitted → no agent tier at all.
 * @param readPermissions - The permission gate's reader, handed in; defaults to the live gate's.
 * @throws {PermissionGateNotLoadedError} When the gate's module has not loaded yet.
 */
export async function readAgentExecutionDefaults(
  manifestDir?: string,
  readPermissions: AgentPermissionsReader = (dir) => gateReader(dir)
): Promise<AgentExecutionDefaults> {
  if (!manifestDir) return {};
  let manifest: Awaited<ReturnType<typeof readManifest>>;
  try {
    manifest = await readManifest(manifestDir);
  } catch {
    return {};
  }
  if (!manifest) return {};
  // The agent's own Files & commands stop is read through the permission
  // gate's reader, never off the manifest here: that reader is the one place
  // an arriving agent's unscreened folder settings are narrowed (spec
  // `agent-permissions`, review D1), and a session, a scheduled run and a room
  // turn all start from this value. A read that fails contributes no stop,
  // except a gate that has not loaded yet: that refuses the turn.
  let filesAndCommands: PermissionStop | undefined;
  try {
    filesAndCommands = (await readPermissions(manifestDir))?.filesAndCommands;
  } catch (err) {
    if (err instanceof PermissionGateNotLoadedError) throw err;
    filesAndCommands = undefined;
  }
  return {
    // The manifest's own runtime travels with its model, because it is what
    // makes the model id readable — see `AgentExecutionDefaults.runtime`.
    runtime: manifest.runtime,
    ...(manifest.model !== undefined ? { model: manifest.model } : {}),
    ...(manifest.effort !== undefined ? { effort: manifest.effort } : {}),
    ...(filesAndCommands ? { filesAndCommands } : {}),
  };
}
