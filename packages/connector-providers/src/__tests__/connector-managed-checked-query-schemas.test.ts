/**
 * The checked-query request shape (DOR-5645): it parses only a document the shared check passes,
 * printed and hashed, from the `cli` surface or DorkOS's own check, and it never overlaps the agent or extension shapes.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  ManagedConnectorCheckedQueryRequestSchema,
  ManagedConnectorCheckedQuerySchema,
  ManagedConnectorExecutionOrQueryRequestSchema,
} from '../connector-managed-checked-query-schemas.js';
import {
  ManagedConnectorAnyExecutionRequestSchema,
  ManagedConnectorExecutionRequestSchema,
  ManagedConnectorSurfaceSchema,
} from '../connector-managed-schemas.js';
import { LINEAR_QUERY_CHECK_VERSION, checkLinearQuery } from '../linear-query-check.js';

const selector = {
  hostedRevisionId: '7e5b1f0a-3c2d-4e5f-8a9b-0c1d2e3f4a5b',
  operationSlug: 'LINEAR_LIST_LINEAR_ISSUES',
  toolkitVersion: '20261116_00',
  schemaHash: 'made-up-schema-hash',
};

/** A query the shared check passes, in the exact printed form both sides send. */
function printed(document: string): string {
  const result = checkLinearQuery(document, {});
  if (!result.ok) throw new Error(`fixture refused: ${result.rule}`);
  return result.checked.query;
}

const document = printed('query FlowViewer { viewer { id name } }');

const request = {
  version: 1,
  kind: 'checked-query',
  checkVersion: LINEAR_QUERY_CHECK_VERSION,
  logicalOperationId: 'logical-1',
  attemptId: 'attempt-1',
  attemptIndex: 1,
  managedConnectionId: 'managed-1',
  agentId: 'agent-1',
  grantScopeVersion: 4,
  attribution: { surface: 'cli', actorKind: 'runtime', actorId: 'agent-1', sessionId: 's-1' },
  readRevision: selector,
  query: {
    document,
    variables: {},
    documentHash: createHash('sha256').update(document).digest('hex'),
  },
} as const;

/** The same request with a different query, hashed to match. */
function withDocument(next: string): typeof request {
  return {
    ...request,
    query: {
      document: next,
      variables: {},
      documentHash: createHash('sha256').update(next).digest('hex'),
    },
  } as unknown as typeof request;
}

describe('the checked-query request', () => {
  it('parses a checked, printed, hashed query from the cli surface', () => {
    expect(ManagedConnectorCheckedQueryRequestSchema.parse(request)).toEqual(request);
    expect(ManagedConnectorExecutionOrQueryRequestSchema.parse(request)).toEqual(request);
  });

  it('runs the shared check again: a mutation, or a query it refuses, never parses', () => {
    for (const bad of [
      'mutation { issueDelete(id: "x") { success } }',
      'query { __schema { types { name } } }',
      'query A { viewer { id } } query B { viewer { id } }',
      'query { viewer { a: id b: id } }',
    ]) {
      expect(ManagedConnectorCheckedQueryRequestSchema.safeParse(withDocument(bad)).success).toBe(
        false
      );
    }
  });

  it('refuses a document that is not in its printed form, or a hash that does not match', () => {
    const unprinted = 'query FlowViewer { viewer { id name } }';
    expect(unprinted).not.toBe(document);
    expect(
      ManagedConnectorCheckedQueryRequestSchema.safeParse(withDocument(unprinted)).success
    ).toBe(false);
    const wrongHash = { ...request, query: { ...request.query, documentHash: 'a'.repeat(64) } };
    expect(ManagedConnectorCheckedQueryRequestSchema.safeParse(wrongHash).success).toBe(false);
  });

  it('refuses another surface, an extension subject, a named action or a missing proof', () => {
    for (const bad of [
      ...['mcp', 'rest', 'event', 'extension'].map((surface) => ({
        ...request,
        attribution: { ...request.attribution, surface },
      })),
      { ...request, grantSubject: 'extension' },
      { ...request, kind: 'agent' },
      { ...request, kind: undefined },
      { ...request, checkVersion: LINEAR_QUERY_CHECK_VERSION - 1 },
      { ...request, checkVersion: LINEAR_QUERY_CHECK_VERSION + 1 },
      { ...request, checkVersion: undefined },
      { ...request, readRevision: undefined },
      { ...request, revision: selector },
      { ...request, operationSlug: 'LINEAR_RUN_QUERY_OR_MUTATION' },
      { ...request, query: { ...request.query, variables: { undeclared: 1 } } },
      { ...request, query: { ...request.query, operationName: 'FlowViewer' } },
    ]) {
      expect(ManagedConnectorCheckedQueryRequestSchema.safeParse(bad).success).toBe(false);
    }
  });

  // A service reads the request with its own `query` rules, through `.extend`.
  it.each([
    ['this schema', ManagedConnectorCheckedQueryRequestSchema],
    [
      'a service’s extension of it',
      ManagedConnectorCheckedQueryRequestSchema.extend({
        query: ManagedConnectorCheckedQuerySchema,
      }),
    ],
  ])('takes DorkOS’s own check only from a chat’s turn: %s', (_what, schema) => {
    const from = (attribution: object) =>
      schema.safeParse({ ...request, attribution: { ...request.attribution, ...attribution } })
        .success;
    expect(from({ surface: 'dorkos-check' })).toBe(true);
    expect(from({ surface: 'dorkos-check', marks: ['tool_read'] })).toBe(true);
    expect(from({ surface: 'dorkos-check', sessionId: undefined })).toBe(false);
    for (const actorKind of ['agent', 'program', 'operator', 'event', 'extension']) {
      expect(from({ surface: 'dorkos-check', actorKind })).toBe(false);
    }
    expect(from({ surface: 'mcp' })).toBe(false);
  });

  it('never overlaps the agent or extension shapes', () => {
    expect(ManagedConnectorAnyExecutionRequestSchema.safeParse(request).success).toBe(false);
    expect(ManagedConnectorExecutionRequestSchema.safeParse(request).success).toBe(false);
    const agentRequest = {
      version: 1,
      logicalOperationId: 'logical-1',
      attemptId: 'attempt-1',
      attemptIndex: 1,
      managedConnectionId: 'managed-1',
      agentId: 'agent-1',
      grantScopeVersion: 4,
      attribution: { surface: 'cli', actorKind: 'agent', actorId: 'agent-1' },
      revision: selector,
      arguments: {},
    };
    expect(ManagedConnectorCheckedQueryRequestSchema.safeParse(agentRequest).success).toBe(false);
    expect(ManagedConnectorExecutionOrQueryRequestSchema.parse(agentRequest)).toEqual(agentRequest);
    // DorkOS's own label is a usage surface, and no exact action can carry it.
    const surface = ManagedConnectorSurfaceSchema.parse('dorkos-check');
    const borrowed = {
      ...agentRequest,
      attribution: { surface, actorKind: 'runtime', actorId: 'agent-1', sessionId: 's-1' },
    };
    expect(ManagedConnectorExecutionOrQueryRequestSchema.safeParse(borrowed).success).toBe(false);
  });
});
