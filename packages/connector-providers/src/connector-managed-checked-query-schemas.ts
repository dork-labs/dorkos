/**
 * The checked read-only Linear query: a third managed execution request shape (DOR-5645), beside
 * the agent request and the extension read (DOR-3547) in `connector-managed-schemas.ts`.
 *
 * Linear's typed actions can't express the reads `/flow` needs (saved-view order, the relation
 * graph, "changed since"), and the raw GraphQL action is classed destructive and is in no grant.
 * This shape lets an agent that already holds **Read** on a managed Linear connection run one
 * **read-only** query through that action, without naming it:
 *
 * - `readRevision` is one `read` revision the agent holds in the named grant scope, **on the
 *   same connection** the query runs on (`managedConnectionId`). The hosted service authorizes it
 *   exactly as it authorizes an agent request's revision, so it proves the Read grant with no new
 *   grant rules. It refuses a revision that is not classed `read`, is not on Linear, or belongs
 *   to another connection.
 * - `checkVersion` names the rules the sender checked under ({@link LINEAR_QUERY_CHECK_VERSION}).
 *   A request on other rules fails to parse, so a side on older rules fails closed rather than
 *   run a query under looser ones.
 * - `query.document` is the checked query, already printed. Parsing this schema runs
 *   {@link checkLinearQuery} again and refuses unless the document is exactly what the check
 *   prints and `documentHash` is its SHA-256, so neither side can skip the check.
 * - The service picks the raw GraphQL action itself and sends it exactly
 *   `{ query_or_mutation: document, variables }`. The request never names an action.
 * - Neither side's receipts, audit rows or logs keep the document text or the variables: only
 *   `documentHash`, the operation name, `readRevision` and, on a refusal, the rule's name.
 *
 * `kind` keeps this shape apart from the other two: both are strict and have no `kind` field.
 *
 * @module connector-providers/connector-managed-checked-query-schemas
 */
import { createHash } from 'node:crypto';
import { ConnectionGrantSubjectSchema } from '@dork-labs/cloud-api';
import { z } from 'zod';
import {
  ManagedConnectorAnyExecutionRequestSchema,
  ManagedConnectorExecutionAttributionSchema,
  ManagedConnectorOperationSelectorSchema,
  ManagedConnectorSurfaceSchema,
} from './connector-managed-schemas.js';
import { ConnectorJsonObjectSchema } from './connector-schemas.js';
import {
  LINEAR_QUERY_CHECK_VERSION,
  MAX_QUERY_BYTES,
  checkLinearQuery,
} from './linear-query-check.js';

/** A lowercase hex SHA-256. */
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** The query a checked request carries: the printed document, its variables and its hash. */
export const ManagedConnectorCheckedQuerySchema = z
  .object({
    document: z.string().min(1).max(MAX_QUERY_BYTES),
    variables: ConnectorJsonObjectSchema,
    documentHash: Sha256HexSchema,
  })
  .strict()
  .superRefine((query, ctx) => {
    const result = checkLinearQuery(query.document, query.variables);
    if (!result.ok) {
      ctx.addIssue({ code: 'custom', path: ['document'], message: `refused: ${result.rule}` });
      return;
    }
    // The printed form is the only form either side sends, so any other spelling is refused.
    if (result.checked.query !== query.document) {
      ctx.addIssue({ code: 'custom', path: ['document'], message: 'refused: not_printed' });
      return;
    }
    if (createHash('sha256').update(query.document).digest('hex') !== query.documentHash) {
      ctx.addIssue({ code: 'custom', path: ['documentHash'], message: 'refused: hash_mismatch' });
    }
  });
/** The query a checked request carries. */
export type ManagedConnectorCheckedQuery = z.infer<typeof ManagedConnectorCheckedQuerySchema>;

/**
 * Where a checked query came from: `cli`, a command in an agent's shell, or `dorkos-check`, a read
 * DorkOS makes for itself. DorkOS's own always runs in a chat's turn, under that chat's own agent,
 * so it names the runtime and the session.
 */
export const ManagedConnectorCheckedQueryAttributionSchema =
  ManagedConnectorExecutionAttributionSchema.extend({
    surface: ManagedConnectorSurfaceSchema.extract(['cli', 'dorkos-check']),
  }).refine(
    ({ surface, actorKind, sessionId }) =>
      surface !== 'dorkos-check' || (actorKind === 'runtime' && sessionId !== undefined),
    { message: 'DorkOS’s own check names the runtime and its session', path: ['surface'] }
  );
/** Where a checked query came from. */
export type ManagedConnectorCheckedQueryAttribution = z.infer<
  typeof ManagedConnectorCheckedQueryAttributionSchema
>;

/**
 * One checked read-only Linear query, derived by the trusted local broker. Every rule sits on a
 * field, never on the whole object: a service replaces `query` with `.extend`, which zod refuses on
 * an object that has a refinement.
 */
export const ManagedConnectorCheckedQueryRequestSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal('checked-query'),
    /** The check rules the sender used: only this side's own version parses. */
    checkVersion: z.literal(LINEAR_QUERY_CHECK_VERSION),
    logicalOperationId: z.string().min(1).max(200),
    attemptId: z.string().min(1).max(200),
    attemptIndex: z.number().int().positive(),
    managedConnectionId: z.string().min(1).max(200),
    agentId: z.string().min(1).max(200),
    /** Which grant scope `grantScopeVersion` names, as on an agent request. Never `extension`. */
    grantSubject: ConnectionGrantSubjectSchema.exclude(['extension']).optional(),
    grantScopeVersion: z.number().int().positive(),
    /** Only a command in an agent's shell, or DorkOS's own check, sends this shape. */
    attribution: ManagedConnectorCheckedQueryAttributionSchema,
    /** One `read` revision the agent holds in the named scope: the proof of its Read grant. */
    readRevision: ManagedConnectorOperationSelectorSchema,
    query: ManagedConnectorCheckedQuerySchema,
  })
  .strict();
/** One checked read-only Linear query, derived by the trusted local broker. */
export type ManagedConnectorCheckedQueryRequest = z.infer<
  typeof ManagedConnectorCheckedQueryRequestSchema
>;

/**
 * Every managed execution request shape, as a service that runs all three reads it: an agent's
 * request, an extension's read, or a checked query. The three never overlap.
 */
export const ManagedConnectorExecutionOrQueryRequestSchema = z.union([
  ManagedConnectorAnyExecutionRequestSchema,
  ManagedConnectorCheckedQueryRequestSchema,
]);
/** Every managed execution request shape. */
export type ManagedConnectorExecutionOrQueryRequest = z.infer<
  typeof ManagedConnectorExecutionOrQueryRequestSchema
>;
