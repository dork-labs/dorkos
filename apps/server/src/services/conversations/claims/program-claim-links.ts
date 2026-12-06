/**
 * The port a program's claim history is written through (DOR-5463), the
 * program twin of `./work-claim-links.ts`: every claim a program takes and
 * every end of one is also an edge in the work graph, from
 * `dork:program:<key id>`, so "who worked on DOR-1234, when" names programs
 * too. The lock stays `work_program_claims`.
 *
 * The service calls the recorder inside its own transaction, so the edge lands
 * with the lock change or not at all. The recorder is set at the composition
 * root (`startup/steps/work-graph.ts`), so this domain imports nothing from the
 * work graph. Recording never decides the claim: the service catches and logs
 * anything it throws.
 *
 * @module services/conversations/claims/program-claim-links
 */
import type { DbTransaction } from '@dorkos/db';

/**
 * What wrote a change, a closed list: the claim tool, the release tool, the
 * lapse sweep (two hours with no verified call from the program), and the end
 * of every claim a program holds when its key is revoked, deleted, turned off
 * or expired.
 */
export type ProgramClaimWriter = 'claim-tool' | 'release-tool' | 'lapse-sweep' | 'program-removed';

/** One change to which program holds a claim. */
export interface ProgramClaimChange {
  /** The program took the claim, or its claim ended. */
  transition: 'claimed' | 'released';
  /** The holding program: its API key's record id. */
  keyId: string;
  /** The ticket or pull request. */
  item: { kind: 'ticket' | 'pr'; id: string };
  /** When it happened (ISO 8601), from the lock: never the time the edge is written. */
  at: string;
  /** What wrote it. */
  writer: ProgramClaimWriter;
}

/** Records one change, inside the claim's transaction. */
export type ProgramClaimRecorder = (tx: DbTransaction, change: ProgramClaimChange) => void;

let recorder: ProgramClaimRecorder | null = null;

/**
 * Set the recorder the program claim service writes each change through.
 *
 * @param next - The recorder.
 * @returns A function that removes it, if it is still the one set.
 */
export function setProgramClaimRecorder(next: ProgramClaimRecorder): () => void {
  recorder = next;
  return () => {
    if (recorder === next) recorder = null;
  };
}

/** The recorder set at startup, or `null` when none is. */
export function programClaimRecorder(): ProgramClaimRecorder | null {
  return recorder;
}
