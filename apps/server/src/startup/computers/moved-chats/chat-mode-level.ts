/**
 * How strict the mode set on a chat is, read off its own row whatever computer
 * and runtime it ran on, so a chat that takes over from it runs no looser
 * (step W20).
 *
 * @module startup/computers/moved-chats/chat-mode-level
 */
import { inArray, sessionMetadata, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode, stricterLevel } from '@dorkos/shared/permission-semantics';
import type { DeclaredModes } from '@dorkos/shared/permission-semantics';
import { forwardedRuntimeOf } from '@dorkos/shared/wire/reads';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { everyIdOf } from '../../../services/session/resolution/session-key-registry.js';

/** A runtime's declared modes, by its type. */
export type ModesOf = (type: string) => DeclaredModes | undefined;

/** A runtime's declared modes from this home's registry. */
export const registeredModes: ModesOf = (type) =>
  runtimeRegistry.has(type)
    ? runtimeRegistry.get(type).getCapabilities().permissionModes
    : undefined;

/**
 * The strictest mode set on any of these chats: `undefined` when none has one.
 * A mode that can't be read counts as the strictest there is.
 *
 * @param db - The database.
 * @param chats - The chats, by any of their ids.
 * @param modesOf - A runtime's declared modes.
 */
export function strictestModeOf(
  db: Db,
  chats: readonly string[],
  modesOf: ModesOf
): TurnPermissionLevel | undefined {
  let strictest: TurnPermissionLevel | undefined;
  const rows = db
    .select({ runtime: sessionMetadata.runtime, mode: sessionMetadata.permissionMode })
    .from(sessionMetadata)
    .where(inArray(sessionMetadata.sessionId, chats.flatMap(everyIdOf)))
    .all();
  for (const { runtime, mode } of rows) {
    if (mode === null) continue;
    const type = runtime && (forwardedRuntimeOf(runtime)?.runtimeType ?? runtime);
    const modes = type ? modesOf(type) : undefined;
    const level = (modes && levelOfMode(modes, mode)) ?? READ_ONLY_LEVEL;
    strictest = strictest ? stricterLevel(strictest, level) : level;
  }
  return strictest;
}
