/**
 * The shapes the agent id fold's boot steps share (DOR-5604).
 *
 * @module startup/steps/boot-upgrades/agent-id-fold/types
 */

/** One agent whose id was folded. */
export interface FoldedAgentId {
  readonly oldId: string;
  readonly newId: string;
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
