/**
 * The checked Linear query (DOR-5645, Security's conditions), through the real registry, the real
 * query authorization, the real broker and a scripted own-key provider: what reaches the provider,
 * which grants count, how the turn is marked, the size and time caps, and the one audit row.
 *
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import { checkLinearQuery } from '@dork-labs/connector-providers/linear-query-check';
import { connectionOperationGrants, connectorOperationRevisions, eq } from '@dorkos/db';
import { markedTurnCardArea } from '../../../../core/capabilities/marked-turn-holds.js';
import {
  readSourcesOf,
  sessionReadOutsideText,
} from '../../../../core/turn-power/live-outsider-turns.js';
import { ConnectorAccessQueryService } from '../../access-query-service.js';
import {
  ISSUE_QUERY,
  LINEAR_A,
  LINEAR_B,
  MAIL,
  OWNER,
  chatDecides,
  excludeAgent,
  freshSession,
  grantRead,
  invokeQuery,
  outcomeOf,
  refusalOf,
  runtimePrincipal,
  turnOffForChat,
  usageRows,
  useLinearQueryHarness,
} from './linear-query.fixtures.js';

const PRINTED =
  'query FlowIssue($id: String!) {\n  issue(id: $id) {\n    ...Core\n    state {\n      name\n    }\n  }\n}\n\nfragment Core on Issue {\n  id\n  identifier\n  title\n}';

/** The issue query, checked. */
function checkedIssue() {
  const result = checkLinearQuery(ISSUE_QUERY, { id: 'DOR-1' });
  if (!result.ok) throw new Error(result.rule);
  return result.checked;
}

describe('a checked Linear query', () => {
  const h = useLinearQueryHarness();
  const issue = { document: ISSUE_QUERY, variables: { id: 'DOR-1' } };

  it('sends the provider only the printed query and its variables, as a read for the turn', async () => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    const response = await invokeQuery(h, chat, issue);
    expect(response).toMatchObject({
      result: { status: 'success', data: { issue: { id: 'i1' } } },
    });
    expect(h.commands).toHaveLength(1);
    expect(h.commands[0]!.operation.operationSlug).toBe('LINEAR_RUN_QUERY_OR_MUTATION');
    // Exactly these two keys: the checked tree's print, never the caller's spelling or a name.
    expect(h.commands[0]!.arguments).toEqual({
      query_or_mutation: PRINTED,
      variables: { id: 'DOR-1' },
    });
    // The turn holds Linear's text, under this account's own source.
    expect(readSourcesOf(chat)).toMatchObject([{ kind: 'connector', connectionId: LINEAR_A }]);
    const [usage] = usageRows(h.db);
    expect(usage).toMatchObject({ surface: 'cli', outcome: 'success' });
    expect(usage!.argumentsHash).toMatch(/^checked-query:sha256:[0-9a-f]{64}$/);
    // An agent's own query is on the usage page; only DorkOS's own checks are left out of it.
    const reads = new ConnectorAccessQueryService(
      h.db,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    expect(reads.listOperatorUsage(OWNER, {}).items).toHaveLength(1);
  });

  it('classes the call read, reaching nobody, whatever the raw action is classed', async () => {
    grantRead(h.db, LINEAR_A);
    const checked = {
      query: PRINTED,
      variables: {},
      operationName: null,
      documentHash: 'a'.repeat(64),
    };
    const authorized = h.linearQuery.prepare(runtimePrincipal(freshSession()), {
      connectionId: LINEAR_A,
      checked,
    });
    const preflight = h.linearQuery.preflightResult(authorized);
    expect(preflight.outward).toBe(false);
    expect(preflight.sameSource).toMatchObject({
      classification: 'read',
      writesBackUnasked: false,
    });
    // No marked-turn card area names it, so a marked turn at Full is never carded for it.
    expect(markedTurnCardArea('connectors.execute_linear_query')).toBeUndefined();
    // The card a read never raises still carries no query text.
    expect(JSON.stringify(preflight.approvalServiceAction)).not.toContain('FlowIssue');
  });

  it.each([
    ['a mutation', 'mutation { issueArchive(id: "x") { success } }', 'not_a_query'],
    ['two operations', 'query A { viewer { id } } query B { viewer { id } }', 'not_one_operation'],
    ['introspection', 'query { __schema { types { name } } }', 'introspection'],
  ])('refuses %s with its rule, sending and marking nothing', async (_name, document, rule) => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    const refused = await refusalOf(invokeQuery(h, chat, { document }));
    expect(refused.payload).toMatchObject({ code: 'LINEAR_QUERY_REFUSED', rule });
    expect(h.commands).toHaveLength(0);
    expect(sessionReadOutsideText(chat)).toBe(false);
    expect(h.audit).toHaveLength(1);
    expect(h.audit[0]).toMatchObject({ outcome: 'refused', reason: rule });
  });

  describe('runs only on a Read level this agent holds on that very account', () => {
    it('refuses an agent holding only hand-picked reads', async () => {
      grantRead(h.db, LINEAR_A, { level: false });
      expect(await outcomeOf(invokeQuery(h, freshSession(), issue))).toBe(
        'CONNECTOR_GRANT_REQUIRED'
      );
    });

    it('refuses a query on account B for Read on account A', async () => {
      grantRead(h.db, LINEAR_A);
      const call = invokeQuery(h, freshSession(), issue, { connectionId: LINEAR_B });
      expect(await outcomeOf(call)).toBe('CONNECTOR_GRANT_REQUIRED');
      expect(h.commands).toHaveLength(0);
    });

    it('refuses an agent left out of the every-agent share, with no level of its own', async () => {
      grantRead(h.db, LINEAR_A, { subject: 'every_agent' });
      expect(await outcomeOf(invokeQuery(h, freshSession(), issue))).toBe('ran');
      excludeAgent(h.db, LINEAR_A);
      expect(await outcomeOf(invokeQuery(h, freshSession(), issue))).toBe(
        'CONNECTOR_GRANT_REQUIRED'
      );
    });

    it('refuses a chat whose own setting decides, even holding every read (v1 limit)', async () => {
      grantRead(h.db, LINEAR_A);
      const chat = freshSession();
      chatDecides(h.db, chat, LINEAR_A);
      expect(await outcomeOf(invokeQuery(h, chat, issue))).toBe('CONNECTOR_GRANT_REQUIRED');
      expect(h.commands).toHaveLength(0);
    });

    it('refuses a chat that turned the account off', async () => {
      grantRead(h.db, LINEAR_A);
      const chat = freshSession();
      turnOffForChat(h.db, chat, LINEAR_A);
      expect(await outcomeOf(invokeQuery(h, chat, issue))).toBe('CONNECTOR_GRANT_REQUIRED');
    });

    it('refuses an account that is not Linear', async () => {
      grantRead(h.db, MAIL);
      const call = invokeQuery(h, freshSession(), issue, { connectionId: MAIL });
      expect(await outcomeOf(call)).toBe('LINEAR_QUERY_UNAVAILABLE');
    });

    it('refuses when the newest raw action is ever classed anything but destructive', async () => {
      grantRead(h.db, LINEAR_A);
      // Revisions are immutable: a catalog that relabels the action stores a newer one.
      h.db
        .insert(connectorOperationRevisions)
        .values({
          id: 'rev-linear-raw-relabelled',
          providerInstanceId: h.providerId,
          toolkit: 'linear',
          operationSlug: 'LINEAR_RUN_QUERY_OR_MUTATION',
          toolkitVersion: '2026-12-02',
          schemaHash: 'sha256:relabelled',
          providerRevisionRef: 'provider-relabelled',
          capabilityClassification: 'read',
          retryPolicy: 'never',
          inputSchemaJson: JSON.stringify({ type: 'object' }),
          discoveredAt: '2026-12-02T12:00:00.000Z',
        })
        .run();
      expect(await outcomeOf(invokeQuery(h, freshSession(), issue))).toBe(
        'LINEAR_QUERY_UNAVAILABLE'
      );
    });
  });

  it('leaves the raw action destructive and in no grant: run directly, it is refused', async () => {
    grantRead(h.db, LINEAR_A);
    const call = h.registry.invoke(
      'connectors.execute_destructive',
      {
        connectionId: LINEAR_A,
        operationRevisionId: 'rev-linear-raw-query',
        arguments: { query_or_mutation: 'query { viewer { id } }' },
      },
      { serverPrincipal: runtimePrincipal(freshSession()) }
    );
    expect(await outcomeOf(call)).toBe('CONNECTOR_GRANT_REQUIRED');
    expect(h.commands).toHaveLength(0);
  });

  it('refuses Read taken away between the check and the send, with nothing sent', async () => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    // The provider re-checks through the query's own preparer just before it sends.
    h.beforeDispatch = () => {
      h.db
        .update(connectionOperationGrants)
        .set({ revokedAt: '2026-12-01T12:00:00.500Z' })
        .where(eq(connectionOperationGrants.connectionId, LINEAR_A))
        .run();
    };
    const response = (await invokeQuery(h, chat, issue)) as { result: { code?: string } };
    expect(response.result.code).toBe('AUTHORITY_CHANGED_BEFORE_DISPATCH');
    expect(h.commands).toHaveLength(0);
    // Nothing reached Linear: the turn holds no Linear text, and the row says it was refused.
    expect(sessionReadOutsideText(chat)).toBe(false);
    expect(h.audit.at(-1)).toMatchObject({
      outcome: 'refused',
      reason: 'AUTHORITY_CHANGED_BEFORE_DISPATCH',
    });
  });

  it('refuses an answer over 1 MB with none of it returned, and records the read', async () => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    h.answers.push({ status: 'success', data: { blob: 'x'.repeat(1_048_577) } });
    const refused = await refusalOf(invokeQuery(h, chat, issue));
    expect(refused.payload).toMatchObject({ code: 'LINEAR_QUERY_TOO_LARGE' });
    expect(JSON.stringify(refused.payload)).not.toContain('xxxx');
    // Linear was called, so the turn is marked; the usage row says the answer was refused.
    expect(sessionReadOutsideText(chat)).toBe(true);
    expect(usageRows(h.db)[0]).toMatchObject({
      outcome: 'error',
      errorCode: 'LINEAR_QUERY_TOO_LARGE',
    });
    expect(h.audit.at(-1)).toMatchObject({ outcome: 'failed', reason: 'LINEAR_QUERY_TOO_LARGE' });
  });

  it('records a Linear error after the send as failed, and marks the turn', async () => {
    grantRead(h.db, LINEAR_A);
    const chat = freshSession();
    h.answers.push({
      status: 'error',
      code: 'PROVIDER_REJECTED',
      message: 'Linear said no',
      retryable: false,
    });
    await invokeQuery(h, chat, issue);
    expect(sessionReadOutsideText(chat)).toBe(true);
    expect(h.audit.at(-1)).toMatchObject({ outcome: 'failed', reason: 'PROVIDER_REJECTED' });
  });

  it('stops at its time limit with nothing returned', async () => {
    grantRead(h.db, LINEAR_A);
    // The platform timer does not run on a fake clock, so the limit's own signal is handed in.
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    h.during = () => limit.abort();
    h.answers.push({ status: 'outcome_unknown', code: 'PROVIDER_TIMED_OUT', message: 'late' });
    const chat = freshSession();
    try {
      const refused = await refusalOf(invokeQuery(h, chat, issue));
      expect(timeout).toHaveBeenCalledWith(30_000);
      expect(refused.payload).toMatchObject({ code: 'LINEAR_QUERY_TIMED_OUT' });
      // It was sent before the limit hit, so the turn is marked and the row says failed.
      expect(sessionReadOutsideText(chat)).toBe(true);
      expect(h.audit.at(-1)).toMatchObject({
        outcome: 'failed',
        reason: 'LINEAR_QUERY_TIMED_OUT',
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it('writes one audit row with the name and the hash, never the text or variables', async () => {
    grantRead(h.db, LINEAR_A);
    await invokeQuery(h, freshSession(), { document: ISSUE_QUERY, variables: { id: 'SECRET-7' } });
    const rows = h.audit.filter((row) => row.action === 'connectors.linear_query');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'ok', source: { surface: 'flow-cli' } });
    expect(rows[0]!.change).toEqual([
      { field: 'kind', after: 'checked-query' },
      { field: 'operationName', after: 'FlowIssue' },
      { field: 'documentHash', after: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { field: 'logicalOperationId', after: expect.any(String) },
    ]);
    const everything = JSON.stringify([h.audit, usageRows(h.db)]);
    expect(everything).not.toContain('SECRET-7');
    expect(everything).not.toContain('identifier');
  });

  it('refuses a broker call carrying a preparer the query authorization did not mint', async () => {
    grantRead(h.db, LINEAR_A);
    const principal = runtimePrincipal(freshSession());
    const minted = h.linearQuery.preparerFor({ connectionId: LINEAR_A, checked: checkedIssue() });
    const authorized = await minted.prepare({ principal } as never);
    // A look-alike with the same methods, built by another caller.
    const forged = { ...minted } as typeof minted;
    const call = h.broker.executeCheckedQuery(
      {
        capabilityId: 'connectors.execute_read',
        target: {
          connectionId: LINEAR_A,
          operationRevisionId: authorized.operation.id,
          arguments: {},
        } as never,
        principal,
        authorityBinding: authorized.authorityBinding,
        surface: 'cli',
        signal: new AbortController().signal,
      },
      { preparer: forged, limitResult: (result) => result, onDispatch: () => {} }
    );
    expect(await outcomeOf(call)).toBe('CONNECTOR_PREFLIGHT_REQUIRED');
    expect(h.commands).toHaveLength(0);
  });

  it('runs only for the shell door: not on the MCP surface', async () => {
    grantRead(h.db, LINEAR_A);
    const call = invokeQuery(h, freshSession(), issue, { surface: 'mcp' });
    expect(await outcomeOf(call)).toBe('CONNECTOR_CALLER_UNSUPPORTED');
    expect(h.commands).toHaveLength(0);
  });
});
