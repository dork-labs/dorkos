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

/** The config sections the fold moves agent ids in. */
export interface AgentIdConfigPort {
  get(section: 'cloud' | 'extensions' | 'harness' | 'permissions'): unknown;
  set(section: 'cloud' | 'extensions' | 'harness' | 'permissions', value: unknown): void;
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
