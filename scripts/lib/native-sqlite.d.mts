/** The two native module versions in a mismatch. */
export interface SqliteMismatch {
  /** The module version the installed file was built for. */
  built: string;
  /** The module version the running Node needs. */
  running: string;
}

export declare const REBUILD_COMMAND: string;
export declare function readMismatch(error: unknown): SqliteMismatch | null;
export declare function isRepoNode(nodeVersion?: string, wanted?: string): boolean;
export declare function nativeFile(root?: string): string;
export declare function openDatabase(root?: string): void;
export declare function findMismatch(open?: () => void): SqliteMismatch | null;
export declare function describeMismatch(
  mismatch: SqliteMismatch,
  nodeVersion?: string,
  repoNode?: boolean
): string;

/** What one try at opening a database showed. */
export interface SqliteProbe {
  /** Whether a database opened. */
  opens: boolean;
  /** The mismatch, or `null` when there is none to report. */
  mismatch: SqliteMismatch | null;
}

/** Everything {@link repair} reads and runs. */
export interface RepairSteps {
  probe: () => SqliteProbe;
  rebuild: () => void;
  file: () => string;
  repoNode: () => boolean;
  log: (line: string) => void;
}

export declare function repair(steps: RepairSteps): 'fine' | 'wrong-node' | 'repaired' | 'failed';
