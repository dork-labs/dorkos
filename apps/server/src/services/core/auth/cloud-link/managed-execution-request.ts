/**
 * What a linked computer may send the hosted connector service to run: an agent's exact action,
 * or a checked read-only Linear query (DOR-5645,
 * `@dork-labs/connector-providers/connector-managed-checked-query-schemas`). Parsing re-runs the
 * query check, so a request that skipped it never leaves this computer.
 *
 * @module services/core/auth/cloud-link/managed-execution-request
 */
import { z } from 'zod';
import { ManagedConnectorCheckedQueryRequestSchema } from '@dork-labs/connector-providers/connector-managed-checked-query-schemas';
import { ManagedConnectorExecutionRequestSchema } from '@dorkos/shared/connector-managed-schemas';

/** An agent's exact action, or a checked read-only Linear query. */
export const ManagedExecutionRequestSchema = z.union([
  ManagedConnectorExecutionRequestSchema,
  ManagedConnectorCheckedQueryRequestSchema,
]);

/** An agent's exact action, or a checked read-only Linear query. */
export type ManagedExecutionRequest = z.infer<typeof ManagedExecutionRequestSchema>;
