/**
 * The nickname a read of an agent serves: the one the registry holds for it
 * (DOR-3065), which keeps each nickname to one agent (`@dorkos/mesh`).
 *
 * @module lib/identity/registered-nickname
 */

/** The registry read this needs. */
export interface RegisteredAgents {
  getByPath?(projectPath: string): { id: string; nickname?: string } | undefined;
}

/**
 * An agent's manifest with the registry's nickname for it, or none when the
 * registry has no such agent in that folder.
 *
 * @param manifest - The agent's manifest.
 * @param home - Its home, as the registry spells it.
 * @param agents - The registry; absent while the mesh is not running.
 */
export function withRegisteredNickname<T extends object>(
  manifest: T,
  home: string,
  agents: RegisteredAgents | undefined
): T {
  const row = agents?.getByPath?.(home);
  const nickname = row && 'id' in manifest && row.id === manifest.id ? row.nickname : undefined;
  const { nickname: _fromFile, ...rest } = manifest as T & { nickname?: unknown };
  return { ...rest, ...(nickname ? { nickname } : {}) } as T;
}
