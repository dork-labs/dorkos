/**
 * The permission setting of a chat whose new id is its computer's already (step W20 S4a): each id
 * has a setting of its own, and the new id keeps the stricter of the two.
 *
 * @module startup/computers/renames/permission-setting
 */
import type { SessionMetadata } from '@dorkos/db';
import {
  clampModeToCeiling,
  levelOfMode,
  strictestTrustModeId,
  type DeclaredModes,
} from '@dorkos/shared/permission-semantics';

/** A chat's stored permission setting, and whether a person chose it. */
export type PermissionSetting = Pick<SessionMetadata, 'permissionMode' | 'permissionModeByPerson'>;

/**
 * The stricter of two ids' settings, or `undefined` when nothing here can say what either allows.
 *
 * - A setting that cannot be read (no record, or a mode the runtime does not have) counts as the
 *   strictest.
 * - No mode follows the agent, which may have no level, so it counts as the runtime's default.
 * - A person's choice on either id stays one, so the chat does not rise past it with its agent.
 *
 * @param modes - The modes of the chat's runtime, or `undefined` when this home has none for it.
 * @param old - The old id's setting, or `undefined` when it cannot be read.
 * @param own - The new id's own, or `undefined` when it cannot be read.
 */
export function stricterSetting(
  modes: DeclaredModes | undefined,
  old: PermissionSetting | undefined,
  own: PermissionSetting | undefined
): PermissionSetting | undefined {
  const byPerson = old?.permissionModeByPerson === true || own?.permissionModeByPerson === true;
  const permissionModeByPerson = byPerson || (own?.permissionModeByPerson ?? null);
  if (old && own && old.permissionMode === own.permissionMode) {
    return { permissionMode: own.permissionMode, permissionModeByPerson };
  }
  const strictest = modes && strictestTrustModeId(modes);
  if (!modes || !strictest) return undefined;
  /** What a setting allows at most, as a mode the runtime has. */
  const read = (setting: PermissionSetting | undefined): string => {
    const mode = setting && (setting.permissionMode ?? modes.default);
    return mode && levelOfMode(modes, mode) ? mode : strictest;
  };
  const [theirs, mine] = [read(old), read(own)];
  const under = (mode: string, cap: string) =>
    clampModeToCeiling(modes, mode, levelOfMode(modes, cap)!);
  // The old id's own mode when that is the stricter, else the most that both allow.
  const held = under(mine, theirs);
  const permissionMode = held !== mine && under(theirs, mine) === theirs ? theirs : held;
  return { permissionMode, permissionModeByPerson };
}
