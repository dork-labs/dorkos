/**
 * What `AgentRegistry` takes from its host, and what it tells it.
 *
 * @module mesh/agent-registry-options
 */

/**
 * One committed change to an agent's IDENTITY — the facts a roster draws with.
 *
 * `registered` is an id the registry had never held, `updated` is a field on an
 * id it already held (a rename, a new icon, a move), `removed` is a row that is
 * gone. Names and ids: a subscriber that wants the manifest reads it back, so
 * this can never be a second, drifting copy of it.
 *
 * **This is the IN-PROCESS shape, and it is wider than the wire.** A server-side
 * subscriber gets `projectPath` because it is genuinely useful in-process and
 * costs nothing to pass. The `agents_changed` broadcast built from it does NOT
 * carry it: that frame goes to every connection on the global stream, including
 * an agent's, nothing on the client reads it, and the narrower payload is the
 * one that needs no argument (`services/core/streams/screen/live-change-broadcasts.ts`).
 */
export interface AgentIdentityChange {
  /** What happened to the row. */
  kind: 'registered' | 'updated' | 'removed';
  /** The agent's ULID. */
  agentId: string;
  /** Where the agent lives — absent only when a removed row could not be read first. */
  projectPath?: string;
  /** The agent's slug (its relay subject), when known. */
  name?: string;
  /** The agent's display name, when it has one. */
  displayName?: string;
  /**
   * Set when a folder scan came across the agent. Whoever started the scan named the folder to
   * look in, not this agent.
   */
  foundByScan?: true;
}

/** How a registry write came about. */
export interface RegistryWriteCause {
  /** A folder scan came across the agent. See {@link AgentIdentityChange.foundByScan}. */
  foundByScan?: boolean;
}

/** Called once per committed identity write. See {@link AgentRegistryOptions.onIdentityChange}. */
export type AgentIdentityObserver = (change: AgentIdentityChange) => void;

/** Optional collaborators for `AgentRegistry`. */
export interface AgentRegistryOptions {
  /**
   * Called once after each committed write that CHANGED an agent's identity —
   * `upsert`, `update`, `remove`, `relocate`.
   *
   * **Health and liveness writes deliberately do not reach it, and not because
   * nothing draws them.** The Team page and the topology view both render
   * `healthStatus`, so health IS on screen. The reason is volume and ownership:
   * `updateHealth` fires on every single message an agent sends, which is a
   * per-message write rate no roster invalidation should ride; and
   * `markUnreachable`/`markReachable` already have an event of their own,
   * `mesh_liveness_changed`, which is what the surfaces that care subscribe to.
   * Two events with two cadences, not one event carrying both.
   *
   * **A write that changes nothing is not a change.** The unified scanner
   * re-yields every manifest-bearing directory it walks past and the reconciler
   * scans every five minutes, so `upsert` is called for every registered agent
   * on a five-minute cadence with byte-identical values. Firing on those would
   * make this a periodic timer wearing an event's name. So each write compares
   * the row before and after (`updatedAt` excluded, since every write moves it)
   * and stays silent when nothing moved.
   *
   * Synchronous, and its throws are caught and logged: a reaction must never
   * abort the write it rode in on.
   */
  onIdentityChange?: AgentIdentityObserver;
  /** How nicknames are made and compared. Absent = nicknames are not compared. */
  namer?: import('./agent-nicknames.js').NicknameNamer;
  /** Where a throwing observer is reported. Defaults to `console`. */
  logger?: import('@dorkos/shared/logger').Logger;
}
