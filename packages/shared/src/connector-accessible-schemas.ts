/**
 * A program's paged reads of what one agent may use through a personal API key
 * (`GET /api/connectors/accessible` and one account's operations): the query
 * and one page of each. Paging is DorkOS's, not the published connector
 * contract's, so these live here and the contract's whole-list shapes stay as
 * they are (an agent's own turn still reads them whole).
 *
 * @module shared/connector-accessible-schemas
 */
import { z } from 'zod';
import {
  ConnectorAccessibleConnectionsResponseSchema,
  ConnectorAccessibleOperationsResponseSchema,
} from './connector-schemas.js';
import { nextCursorOutput, pageCursorInput, pageLimitInput } from './paging.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The agent and the page, for both accessible reads; a cursor is bound to its agent and account. */
export const ConnectorAccessibleQuerySchema = z
  .object({ agentId: z.string().min(1), cursor: pageCursorInput, limit: pageLimitInput() })
  .strict();
/** The query of a program's paged accessible reads, as parsed. */
export type ConnectorAccessibleQuery = z.infer<typeof ConnectorAccessibleQuerySchema>;

/** One page of the accounts one agent may use, by account name, then id. */
export const ConnectorAccessibleConnectionsPageSchema =
  ConnectorAccessibleConnectionsResponseSchema.extend({ nextCursor: nextCursorOutput });
/** One page of the accounts one agent may use, by account name, then id. */
export type ConnectorAccessibleConnectionsPage = z.infer<
  typeof ConnectorAccessibleConnectionsPageSchema
>;

/** One page of the operations one agent may run on one account, by slug, then revision id. */
export const ConnectorAccessibleOperationsPageSchema =
  ConnectorAccessibleOperationsResponseSchema.extend({ nextCursor: nextCursorOutput });
/** One page of the operations one agent may run on one account, by slug, then revision id. */
export type ConnectorAccessibleOperationsPage = z.infer<
  typeof ConnectorAccessibleOperationsPageSchema
>;
