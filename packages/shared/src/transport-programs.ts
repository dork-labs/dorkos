/**
 * The programs slice of the {@link Transport} port (DOR-5313): the owner's API
 * keys and what each may do, on `/api/programs`, for Settings → Login &
 * security.
 *
 * A change that needs "Confirm it's you" (making one, or giving one more)
 * waits on the sheet inside the call and answers with what the change itself
 * answered. A cancel rejects with `code: 'step_up_required'`, having changed
 * nothing. Only {@link ProgramsTransport.createProgram}'s answer carries a key,
 * once; nothing caches it.
 *
 * @module shared/transport-programs
 */
import type {
  ProgramCreated,
  ProgramCreateInput,
  ProgramListPage,
  ProgramUpdateInput,
  ProgramView,
} from './program-schemas.js';

/** The program methods every Transport implements. */
export interface ProgramsTransport {
  /**
   * One page of the owner's programs, newest made first.
   *
   * @param query - The page: `cursor` from the last page, `limit` 1 to 200.
   */
  listPrograms(query?: { cursor?: string; limit?: number }): Promise<ProgramListPage>;

  /**
   * Make a program: its key, shown this once, and what it may do.
   *
   * @param input - Its name, and its level, Trust its words and reach.
   */
  createProgram(input: ProgramCreateInput): Promise<ProgramCreated>;

  /**
   * Rename a program, or change its level, Trust its words or reach.
   *
   * @param programId - The program.
   * @param change - Only the fields to change.
   */
  updateProgram(
    programId: string,
    change: Omit<ProgramUpdateInput, 'programId'>
  ): Promise<ProgramView>;

  /**
   * Revoke a program: its key stops working on its next request.
   *
   * @param programId - The program.
   */
  revokeProgram(programId: string): Promise<void>;
}
