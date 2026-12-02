/**
 * The shapes the agent id fold's boot steps share (DOR-5604).
 *
 * @module startup/steps/boot-upgrades/agent-id-fold/types
 */

/** One agent whose id was folded. */
export interface FoldedAgentId {
  readonly oldId: string;
  readonly newId: string;
  /**
   * A move driven by the fold's audit entries alone, unchecked against the
   * install id (DOR-5632, P3). Every store that limits the agent adds an entry
   * under the new id and keeps the old one, so nothing is dropped. A store
   * marked `grants` runs only on a fold the install id or the agent's own
   * folder backs, and its mover may move outright.
   */
  readonly carryOnly?: boolean;
}

/**
 * The config leaves the fold moves agent ids in, read and written one leaf at a
 * time so nothing else in a section is written back (no defaults frozen in).
 */
export interface AgentIdConfigPort {
  getDot(key: string): unknown;
  setDot(key: string, value: unknown): unknown;
}

/** Where the disk half reads and writes. */
export interface AgentIdDiskContext {
  /** DorkOS's data directory. */
  readonly dorkHome: string;
  /** Relay's data directory. */
  readonly relayDir: string;
  /** `config.json`, through the config manager. */
  readonly config: AgentIdConfigPort;
}
