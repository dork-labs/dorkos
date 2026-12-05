/**
 * What the marketplace tools tell an agent when a call fails (DOR-2137).
 *
 * A raw error can name folders in the DorkOS data folder (`ENOENT: … open
 * '<data folder>/…'`, a containment refusal, the scaffolder's "already
 * exists"), so no tool returns one. A failure is read the way the HTTP routes
 * read it (`marketplaceProblemOf`): the sentence a person would see, its code,
 * and its extension members. An unknown failure says only that something went
 * wrong, and the raw error goes to the server log.
 *
 * @module services/marketplace-mcp/tool-errors
 */
import { isProblem, type Problem } from '@dorkos/shared/problem';
import { marketplaceProblemOf } from '../marketplace/lib/error-problem.js';

/**
 * The failure as a problem document, ready to read from.
 *
 * @param err - What was thrown.
 */
export function toolProblem(err: unknown): Problem {
  return marketplaceProblemOf(err);
}

/**
 * The sentence an agent is told for a failure. A string is the tool's own
 * sentence and is sent as written; a problem already read from the failure is
 * not read again (each read logs); anything else is read as a problem.
 *
 * @param err - What was thrown, its problem, or the tool's own sentence.
 */
export function toolErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  const problem = isProblem(err) ? err : toolProblem(err);
  return problem.detail ?? problem.title;
}
