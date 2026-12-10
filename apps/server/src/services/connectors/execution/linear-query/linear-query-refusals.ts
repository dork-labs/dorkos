/**
 * How a checked Linear query (DOR-5645) refuses: the codes an agent reads, and their fixed
 * sentences. A refusal never carries the document, its variables or anything Linear returned; the
 * one field it carries is the name of the query rule that refused it.
 *
 * @module services/connectors/execution/linear-query/linear-query-refusals
 */
import type { LinearQueryRefusalRule } from '@dork-labs/connector-providers/linear-query-check';
import type { ProblemCode } from '@dorkos/shared/problem';
import { refusal } from '../live-checks/execution-row.js';

/** The query broke one of the read-only rules; nothing was sent to Linear. */
export const LINEAR_QUERY_REFUSED_SENTENCE =
  'A Linear query must be one read-only query within DorkOS’s limits. This one wasn’t, so nothing was sent.';

/** Linear's answer was over the size cap; nothing of it reaches the turn. */
export const LINEAR_QUERY_TOO_LARGE_SENTENCE =
  'Linear’s answer was too large, so none of it was kept. Ask for fewer items per page.';

/** The account can't take a checked query. */
export const LINEAR_QUERY_UNAVAILABLE_SENTENCE =
  'This account can’t run a Linear query through DorkOS. Only a Linear account the person connected can.';

/** Linear did not answer in time. */
export const LINEAR_QUERY_TIMED_OUT_SENTENCE =
  'Linear didn’t answer in time, so nothing was read. Try again with fewer items per page.';

/**
 * The refusal for a document that broke a query rule.
 *
 * @param rule - The rule's name, for the caller and the audit row.
 */
export function linearQueryRefused(rule: LinearQueryRefusalRule): ReturnType<typeof refusal> {
  return refusal({
    code: 'LINEAR_QUERY_REFUSED',
    error: LINEAR_QUERY_REFUSED_SENTENCE,
    rule,
  });
}

/** The refusal for an answer over the size cap. */
export function linearQueryTooLarge(): ReturnType<typeof refusal> {
  return refusal({
    code: 'LINEAR_QUERY_TOO_LARGE',
    error: LINEAR_QUERY_TOO_LARGE_SENTENCE,
  });
}

/** The refusal for an account that can't take a checked query. */
export function linearQueryUnavailable(): ReturnType<typeof refusal> {
  return refusal({
    code: 'LINEAR_QUERY_UNAVAILABLE',
    error: LINEAR_QUERY_UNAVAILABLE_SENTENCE,
  });
}

/** One refusal over HTTP: its problem code, its fixed sentence, and the fields it carries. */
interface LinearQueryToolRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly carries?: readonly string[];
}

/**
 * The checked query's refusals as the shell read door answers them over HTTP
 * (`routes/capability-refusals.ts`): fixed sentences, and only the rule's name carried.
 */
export const LINEAR_QUERY_TOOL_REFUSALS: Readonly<Record<string, LinearQueryToolRefusal>> = {
  LINEAR_QUERY_REFUSED: {
    code: 'linear_query_refused',
    detail: LINEAR_QUERY_REFUSED_SENTENCE,
    carries: ['rule'],
  },
  LINEAR_QUERY_TOO_LARGE: {
    code: 'linear_query_too_large',
    detail: LINEAR_QUERY_TOO_LARGE_SENTENCE,
  },
  LINEAR_QUERY_UNAVAILABLE: { code: 'not_supported', detail: LINEAR_QUERY_UNAVAILABLE_SENTENCE },
  LINEAR_QUERY_TIMED_OUT: {
    code: 'temporarily_unavailable',
    detail: LINEAR_QUERY_TIMED_OUT_SENTENCE,
  },
};
