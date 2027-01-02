/**
 * DorkOS's own sync checks on an account connected through a DorkOS account, through everything that
 * is real on this computer: the check, the query authorization, the broker, the managed provider and
 * the request schema. Only the cloud call is scripted. All ids are made up.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionAccessLevels,
  connectorManagedAuthorityOutbox,
  connectorOperationRevisions,
  connectorSyncResults,
} from '@dorkos/db';
import {
  ManagedConnectorCheckedQueryRequestSchema,
  type ManagedConnectorCheckedQueryRequest,
} from '@dork-labs/connector-providers/connector-managed-checked-query-schemas';
import type { ConnectorProviderInstanceId } from '@dorkos/shared/connector-provider';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import {
  LINEAR_A,
  REV,
  freshSession,
  runtimePrincipal,
  usageRows,
  useLinearQueryHarness,
} from '../../../execution/__tests__/linear-query/linear-query.fixtures.js';
import { makeManaged } from '../../../execution/__tests__/linear-query/linear-query-managed.fixtures.js';
import { ConnectorExecutionBroker } from '../../../execution/execution-broker.js';
import { ManagedConnectorExecutionContextStore } from '../../../execution/managed-execution-context.js';
import { ConnectorUsageStore } from '../../../execution/usage-store.js';
import {
  ManagedCloudConnectorProvider,
  type ManagedConnectorCloudPort,
} from '../../../providers/managed/managed-cloud.js';
import { quietSyncChecks } from '../quiet-checks.js';
import { linearSyncCheck } from '../sync-check.js';
import { syncResultStore } from '../sync-results-store.js';
import type { QuietSyncChecks } from '../team-write-run.js';

const AT = '2026-12-01T12:00:00.000Z';
const LONG_AGO = '2026-11-01T12:00:00.000Z';
const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const ISSUE_ID = '11111111-1111-4111-8111-aaaaaaaaaaaa';
const NEXT_ISSUE = '22222222-2222-4222-8222-bbbbbbbbbbbb';
const COMMENT = 'rev-linear-comment';

describe('DorkOS’s own checks on a DorkOS account', () => {
  const h = useLinearQueryHarness();
  /** Every request that reached DorkOS's servers, as they parse it. */
  let sent: ManagedConnectorCheckedQueryRequest[];
  /** Whether the turn is still live, by how often the broker has asked. */
  let live: (asked: number) => boolean;
  let quiet: QuietSyncChecks;
  let deps: Parameters<typeof linearSyncCheck>[0];

  beforeEach(() => {
    makeManaged(h);
    h.db
      .insert(connectorOperationRevisions)
      .values({
        id: COMMENT,
        providerInstanceId: h.providerId,
        toolkit: 'linear',
        operationSlug: 'LINEAR_CREATE_LINEAR_COMMENT',
        toolkitVersion: '2026-12-01',
        schemaHash: 'sha256:comment',
        providerRevisionRef: 'provider-comment',
        capabilityClassification: 'write',
        retryPolicy: 'never',
        inputSchemaJson: JSON.stringify({ type: 'object' }),
        discoveredAt: AT,
      })
      .run();
    sent = [];
    live = () => true;
    let asked = 0;
    const contexts = new ManagedConnectorExecutionContextStore();
    const executeManagedConnectorOperation = async (raw: unknown) => {
      const request = ManagedConnectorCheckedQueryRequestSchema.parse(raw);
      sent.push(request);
      const { id, teamId } = request.query.variables;
      const clean = { id, syncedWith: [], team: { id: TEAM_ID }, attachments: { nodes: [] } };
      const data = teamId ? { team: { id: teamId, issues: { nodes: [] } } } : { issue: clean };
      const { logicalOperationId, attemptId, attemptIndex } = request;
      return {
        state: 'completed',
        result: { status: 'success', data },
        receipt: {
          version: 1,
          receiptId: `receipt-${attemptId}`,
          logicalOperationId,
          attemptId,
          attemptIndex,
          outcome: 'success',
          completedAt: AT,
          recordedAt: AT,
        },
      };
    };
    h.through = new ManagedCloudConnectorProvider({
      instanceId: h.providerId as ConnectorProviderInstanceId,
      cloud: { executeManagedConnectorOperation } as unknown as ManagedConnectorCloudPort,
      executionContext: (command) => contexts.resolve(command),
    });
    const broker = new ConnectorExecutionBroker(
      h.authorization,
      new ConnectorUsageStore(h.db),
      { revalidate: () => live((asked += 1)) },
      () => new Date(AT),
      contexts
    );
    deps = { authorization: h.linearQuery, broker };
    quiet = quietSyncChecks(
      { authorization: h.linearQuery, broker, db: h.db, activity: new ActivityService(h.db) },
      { gapMs: 0, retryWaitsMs: [] }
    );
  });
  // One still waiting would call the next test’s `live`, and change that test’s access too early.
  afterEach(() => quiet.stop());

  const store = () => syncResultStore(h.db);
  const rows = () => store().read(LINEAR_A);
  const asked = () => sent.map(({ query }) => query.variables.id ?? query.variables.teamId);

  /** One finished call from a new chat, as the connector tools hand it over. */
  function note(operationRevisionId: string, sentArguments: Record<string, unknown>) {
    const sessionId = freshSession();
    quiet.note({
      connectionId: LINEAR_A,
      operationRevisionId,
      arguments: sentArguments,
      data: {},
      principal: runtimePrincipal(sessionId),
    });
    return sessionId;
  }
  const read = (id: string) => note(REV.readIssue, { issue_id: id });
  const comment = (id: string) => note(COMMENT, { issueId: id, body: 'Done.' });

  it('asks after a call and saves the answer, under its own label', async () => {
    const sessionId = comment(ISSUE_ID);
    await vi.waitFor(() =>
      expect(rows()).toMatchObject([
        { subjectId: ISSUE_ID, state: 'not-synced' },
        { subjectId: TEAM_ID, state: 'not-synced' },
      ])
    );
    const own = { surface: 'dorkos-check', actorKind: 'runtime', sessionId };
    expect(sent.map(({ attribution }) => attribution)).toMatchObject([own, own]);
    expect(usageRows(h.db)).toMatchObject([
      { surface: 'dorkos-check', outcome: 'success' },
      { surface: 'dorkos-check', outcome: 'success' },
    ]);
  });

  it('tells a write’s check that the issue is not synced', async () => {
    const principal = runtimePrincipal(freshSession());
    const target = { connectionId: LINEAR_A, toolkit: 'linear', principal };
    const issue = { kind: 'issue', id: ISSUE_ID } as const;
    const team = { kind: 'team', id: TEAM_ID } as const;
    await expect(linearSyncCheck(deps)({ ...target, asked: [issue] })).resolves.toBe(false);
    await expect(linearSyncCheck(deps)({ ...target, asked: [team] })).resolves.toBe(false);
    expect(sent.map(({ attribution }) => attribution.surface)).toEqual([
      'dorkos-check',
      'dorkos-check',
    ]);
  });

  /** Ways a turn can lose its say after the call and before its check is sent. */
  const ENDINGS: [string, (asked: number) => boolean][] = [
    ['the turn ends before the check', () => false],
    ['the turn ends just before it is sent', (asked) => asked === 1],
    [
      'access changes as it is checked',
      () => {
        h.db.update(connectorManagedAuthorityOutbox).set({ scopeVersion: 4 }).run();
        return true;
      },
    ],
  ];

  it.each(ENDINGS)('sends nothing when %s, and the next call asks', async (_what, ending) => {
    live = ending;
    read(ISSUE_ID);
    await vi.waitFor(() =>
      expect(rows()).toMatchObject([
        { subjectId: ISSUE_ID, detail: 'PENDING', attempts: 0, checkedAt: null },
      ])
    );
    expect(sent).toEqual([]);

    live = () => true;
    read(NEXT_ISSUE);
    await vi.waitFor(() =>
      expect(rows().map(({ subjectId, state }) => [subjectId, state])).toEqual(
        expect.arrayContaining([
          [ISSUE_ID, 'not-synced'],
          [NEXT_ISSUE, 'not-synced'],
        ])
      )
    );
    expect(asked()).toEqual(expect.arrayContaining([ISSUE_ID, NEXT_ISSUE]));
  });

  it.each<[string, () => void]>([
    [
      'an old failed answer',
      () => {
        h.db
          .insert(connectorSyncResults)
          .values({
            connectionId: LINEAR_A,
            kind: 'issue',
            subjectId: ISSUE_ID,
            state: 'cant-tell',
            detail: 'TIMED_OUT',
            pullRequestLinked: false,
            teamId: null,
            attempts: 1,
            checkedAt: LONG_AGO,
          })
          .run();
      },
    ],
    [
      'a synced answer that came in meanwhile',
      () =>
        void store().save(
          LINEAR_A,
          { kind: 'issue', id: ISSUE_ID },
          {
            answer: { state: 'synced', service: 'jira' },
            id: ISSUE_ID,
            teamId: undefined,
            pullRequestLinked: false,
          }
        ),
    ],
  ])('leaves %s alone when the check is never sent', async (what, arrange) => {
    const meanwhile = what.includes('meanwhile');
    if (!meanwhile) arrange();
    let refused = false;
    live = () => {
      if (meanwhile) arrange();
      refused = true;
      return false;
    };
    const before = rows();
    read(ISSUE_ID);
    await vi.waitFor(() => expect(refused).toBe(true));
    const then = meanwhile ? rows() : before;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rows()).toEqual(then);
    expect(rows()).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it('sends nothing once the agent’s access is taken away', async () => {
    comment(ISSUE_ID);
    h.db.delete(connectionAccessLevels).run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The write's row waits for an agent that can read, and doesn't rest.
    expect(rows()).toMatchObject([{ detail: 'PENDING', attempts: 0, checkedAt: null }]);
    expect(sent).toEqual([]);
    expect(usageRows(h.db)).toEqual([]);
  });

  it('saves a read’s failed check while the hosted access is still syncing', async () => {
    h.db.update(connectorManagedAuthorityOutbox).set({ state: 'pending' }).run();
    read(ISSUE_ID);
    await vi.waitFor(() =>
      expect(rows()).toMatchObject([
        { subjectId: ISSUE_ID, detail: 'CONNECTOR_MANAGED_AUTHORITY_PENDING', attempts: 1 },
      ])
    );
    expect(sent).toEqual([]);
  });
});
