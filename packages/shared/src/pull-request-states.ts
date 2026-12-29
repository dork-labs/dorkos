/**
 * Whether a pull request is open, merged or closed (DOR-5458), as the app's lists show it. Read
 * through the owner's GitHub connection, for the owner alone.
 *
 * @module shared/pull-request-states
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The most pull requests one read asks about. */
export const PULL_REQUEST_STATES_MAX_REFS = 50;

/** A pull request's state. A draft is `open`. */
export const PullRequestStateSchema = z
  .enum(['open', 'merged', 'closed'])
  .openapi('PullRequestState');
/** A pull request's state. */
export type PullRequestState = z.infer<typeof PullRequestStateSchema>;

/** One pull request and its state. */
export const PullRequestStateItemSchema = z
  .object({
    ref: z.string().describe('The pull request, `owner/repo#number` in lower case.'),
    state: PullRequestStateSchema,
  })
  .openapi('PullRequestStateItem');
/** One pull request and its state. */
export type PullRequestStateItem = z.infer<typeof PullRequestStateItemSchema>;

/** The states that could be read; a pull request whose state couldn't be told is left out. */
export const PullRequestStatesSchema = z
  .object({ states: z.array(PullRequestStateItemSchema) })
  .openapi('PullRequestStates');
/** The states that could be read. */
export type PullRequestStates = z.infer<typeof PullRequestStatesSchema>;
