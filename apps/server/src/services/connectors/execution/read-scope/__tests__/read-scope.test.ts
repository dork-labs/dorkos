/**
 * A trusted source narrowed to one place inside an account (spec `fewer-asks` §7.2, Security's
 * Musts 1-3): a connector read leaves the turn unmarked only when the server proved, in the same
 * call, that the read came from that place. Through the real `connectors.execute_read`, its real
 * preflight, the real authorization service and the real mark path; the app is a stand-in that
 * answers each read from the made-up data below and records which reads ran.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  createDb,
  eq,
  runMigrations,
  type Db,
} from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import type { ConnectorExternalAccountRef } from '@dorkos/shared/connector-provider';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { ApprovalService } from '../../../../core/approvals/index.js';
import { composeRegistry, type CapabilityRegistry } from '../../../../core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import { eventFanOut } from '../../../../core/event-fan-out.js';
import { marksOf, recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import {
  connectionIsNarrowed,
  setTrustedSourcesPort,
} from '../../../../core/turn-power/mark-record/trusted-sources.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { ConnectorRegistry } from '../../../registry.js';
import { createServerPrincipal } from '../../../principal/server-principal.js';
import { ConnectorExecutionAuthorizationService } from '../../authorization-service.js';
import type { ConnectorExecutionBroker } from '../../execution-broker.js';
import type { ConnectorAccessQueryService } from '../../access-query-service.js';
import { connectorExecutionDomain } from '../../execution-capabilities.js';
import { readScopeProver } from '../read-scope-proof.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const AGENT = { agentPath: '/agents/wren', displayName: 'Wren', createdAt: '2026-12-20T12:00:00Z' };
const LINEAR = 'conn-linear';
const LINEAR_B = 'conn-linear-b';
const GITHUB = 'conn-github';
const SLACK = 'conn-slack';
const ENG = '11111111-2222-4333-8444-555555555555';
const OPS = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const AT = '2026-12-20T12:00:00.000Z';

/** Every read the stand-in app answers, by connection and exact name. */
const READS: ReadonlyArray<readonly [string, string, string]> = [
  [LINEAR, 'linear', 'LINEAR_LIST_ISSUES_BY_TEAM_ID'],
  [LINEAR, 'linear', 'LINEAR_GET_LINEAR_ISSUE'],
  [LINEAR, 'linear', 'LINEAR_GET_COMMENT'],
  [LINEAR, 'linear', 'LINEAR_RUN_QUERY'],
  [LINEAR, 'linear', 'LINEAR_SEARCH_ISSUES'],
  [LINEAR_B, 'linear', 'LINEAR_LIST_ISSUES_BY_TEAM_ID'],
  [GITHUB, 'github', 'GITHUB_GET_A_REPOSITORY'],
  [GITHUB, 'github', 'GITHUB_GET_REPOSITORY_CONTENT'],
  [GITHUB, 'github', 'GITHUB_LIST_COMMITS'],
  [GITHUB, 'github', 'GITHUB_GET_AN_ISSUE'],
  [GITHUB, 'github', 'GITHUB_GET_A_PULL_REQUEST'],
  [GITHUB, 'github', 'GITHUB_LIST_ISSUE_COMMENTS'],
  [SLACK, 'slack', 'SLACK_FETCH_CONVERSATION_HISTORY'],
  [SLACK, 'slack', 'SLACK_SEARCH_MESSAGES'],
];

/** A narrowed entry, as the store holds it. */
function narrowed(connectionId: string, kind: 'team' | 'repo' | 'channel', value: string) {
  return {
    kind: 'connection',
    connectionId,
    scope: { kind, value },
    id: `ts_${`${connectionId}${value}`.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 43),
    addedAt: AT,
  } satisfies TrustedSource;
}

describe('a trusted source narrowed to one place inside an account', () => {
  let db: Db;
  let registry: CapabilityRegistry;
  let list: unknown[];
  /** Issue → its team now; a test moves an issue by changing it. */
  let issueTeams: Map<string, string>;
  /** Repo → whether it is private, and the name the app answers with; absent: the app won't say. */
  let repos: Map<string, { private: boolean; answersAs?: string }>;
  const slugOf = new Map<string, string>();
  const ran: string[] = [];
  let counter = 0;

  const execute = vi.fn(
    async (request: {
      target: { operationRevisionId: string; arguments: Record<string, unknown> };
    }) => {
      const slug = slugOf.get(request.target.operationRevisionId) ?? '';
      const args = request.target.arguments;
      ran.push(slug);
      const data =
        slug === 'LINEAR_GET_LINEAR_ISSUE'
          ? { issue: { title: 'made up', team: { id: issueTeams.get(String(args.issue_id)) } } }
          : slug === 'LINEAR_GET_COMMENT'
            ? { body: 'made up', issue: { id: 'ISS-2' } }
            : slug === 'GITHUB_GET_A_REPOSITORY'
              ? repoAnswer(`${String(args.owner)}/${String(args.repo)}`)
              : { text: 'made up' };
      return { logicalOperationId: 'op', attemptCount: 1, result: { status: 'success', data } };
    }
  );

  function repoAnswer(fullName: string) {
    const repo = repos.get(fullName.toLowerCase());
    if (repo === undefined) return { message: 'Not Found' };
    return { data: { full_name: repo.answersAs ?? fullName, private: repo.private } };
  }

  beforeEach(() => {
    list = [];
    ran.length = 0;
    execute.mockClear();
    issueTeams = new Map([
      ['ISS-1', ENG],
      ['ISS-2', ENG],
    ]);
    repos = new Map([
      ['acme/garden', { private: true }],
      ['acme/orchard', { private: false }],
      ['acme/shed', { private: true, answersAs: 'acme/barn' }],
    ]);
    resetChosenTurns();
    resetLiveOutsiderTurns();
    registerTestHomes([AGENT.agentPath]);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => list,
      ownerMadeAt: (at) => at === AGENT.agentPath,
    });
    db = createDb(':memory:');
    runMigrations(db);
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
    });
    const connectorRegistry = new ConnectorRegistry({ db });
    connectorRegistry.register(provider);
    db.update(connectorProviderInstances)
      .set({
        ownerKind: 'local_install',
        ownerId: OWNER.installationId,
        executionConfigDigest: 'material-a',
        executionConfigGeneration: 1,
      })
      .where(eq(connectorProviderInstances.id, provider.instanceId))
      .run();
    for (const [id, toolkit] of [
      [LINEAR, 'linear'],
      [LINEAR_B, 'linear'],
      [GITHUB, 'github'],
      [SLACK, 'slack'],
    ] as const) {
      db.insert(connections)
        .values({
          id,
          providerInstanceId: provider.instanceId,
          externalAccountRef: `account-${id}` as ConnectorExternalAccountRef,
          toolkit,
          label: 'Work',
          identityHint: 'wren@example.com',
          status: 'active',
          lifecycleState: 'connected',
          enabled: true,
          grantReconciliationStatus: 'ready',
          createdAt: AT,
          updatedAt: AT,
        })
        .run();
    }
    for (const [connectionId, toolkit, slug] of READS) {
      const id = revisionId(slug);
      slugOf.set(id, slug);
      db.insert(connectorOperationRevisions)
        .values({
          id,
          providerInstanceId: provider.instanceId,
          toolkit,
          operationSlug: slug,
          toolkitVersion: '2026-12-01',
          schemaHash: `sha256:${id}`,
          providerRevisionRef: `provider-${id}`,
          capabilityClassification: 'read',
          retryPolicy: 'never' as const,
          inputSchemaJson: JSON.stringify({ type: 'object' }),
          discoveredAt: AT,
        })
        .onConflictDoNothing()
        .run();
      db.insert(connectionOperationGrants)
        .values({
          id: `grant-${connectionId}-${id}`,
          subjectType: 'agent' as const,
          subjectId: 'agent-wren',
          agentId: 'agent-wren',
          connectionId,
          operationRevisionId: id,
          createdBy: 'operator',
          createdAt: AT,
        })
        .run();
    }
    const approvals = new ApprovalService(db, { describeCapability: (id) => registry.get(id) });
    initCapabilityTierGate({ approvals });
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    const authorization = new ConnectorExecutionAuthorizationService(db, connectorRegistry, {
      ownsAgent: () => false,
    });
    const broker = { execute } as unknown as ConnectorExecutionBroker;
    registry = composeRegistry([connectorExecutionDomain], {
      connectorExecutionDeps: {
        authorization,
        broker,
        access: {} as ConnectorAccessQueryService,
        readScope: readScopeProver({ authorization, broker, db, narrowed: connectionIsNarrowed }),
      },
    } as never);
  });

  afterEach(() => {
    setTrustedSourcesPort(undefined);
    resetCapabilityTierGate();
    resetPermissionGate();
    resetChosenTurns();
    resetLiveOutsiderTurns();
    clearTestHomes();
    vi.restoreAllMocks();
  });

  /** One revision per name: the two Linear accounts share theirs. */
  function revisionId(slug: string) {
    return `rev-${slug.toLowerCase()}`;
  }

  /** A fresh chat that ran one turn, then one read from it; whether the turn is marked after. */
  async function marksAfter(connectionId: string, slug: string, args: Record<string, unknown>) {
    const chat = `read-scope-${(counter += 1)}`;
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => 'bypassPermissions'
    );
    for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: AGENT.agentPath })) {
      // drain
    }
    const serverPrincipal = createServerPrincipal({
      kind: 'runtime',
      owner: OWNER,
      bindingId: 'binding-a',
      runtime: 'claude-code',
      canonicalSessionId: chat,
      agentId: 'agent-wren',
      agentPath: AGENT.agentPath,
      canonicalCwd: AGENT.agentPath,
    });
    await registry.invoke(
      'connectors.execute_read',
      { connectionId, operationRevisionId: revisionId(slug), arguments: args },
      { serverPrincipal, identity: AGENT }
    );
    return marksOf(chat, AGENT.agentPath).outsider === true;
  }

  describe('Linear, by team', () => {
    it('leaves a read of the trusted team, named by its id, unmarked', async () => {
      list = [narrowed(LINEAR, 'team', ENG)];
      expect(await marksAfter(LINEAR, 'LINEAR_LIST_ISSUES_BY_TEAM_ID', { team_id: ENG })).toBe(
        false
      );
      expect(await marksAfter(LINEAR, 'LINEAR_LIST_ISSUES_BY_TEAM_ID', { team_id: OPS })).toBe(
        true
      );
      expect(await marksAfter(LINEAR, 'LINEAR_LIST_ISSUES_BY_TEAM_ID', {})).toBe(true);
    });

    it("reads an issue's team from the app at read time, so a moved issue never keeps its old team", async () => {
      list = [narrowed(LINEAR, 'team', ENG)];
      expect(await marksAfter(LINEAR, 'LINEAR_GET_LINEAR_ISSUE', { issue_id: 'ISS-1' })).toBe(
        false
      );
      expect(ran.filter((slug) => slug === 'LINEAR_GET_LINEAR_ISSUE')).toHaveLength(2);
      issueTeams.set('ISS-1', OPS);
      expect(await marksAfter(LINEAR, 'LINEAR_GET_LINEAR_ISSUE', { issue_id: 'ISS-1' })).toBe(true);
      // An issue whose team can't be read proves nothing.
      expect(await marksAfter(LINEAR, 'LINEAR_GET_LINEAR_ISSUE', { issue_id: 'ISS-9' })).toBe(true);
    });

    it("reads a comment's issue, then that issue's team", async () => {
      list = [narrowed(LINEAR, 'team', ENG)];
      expect(await marksAfter(LINEAR, 'LINEAR_GET_COMMENT', { id: 'comment-1' })).toBe(false);
      issueTeams.set('ISS-2', OPS);
      expect(await marksAfter(LINEAR, 'LINEAR_GET_COMMENT', { id: 'comment-1' })).toBe(true);
    });

    it('marks a raw query, a search, and a read of another account that names the same team', async () => {
      list = [narrowed(LINEAR, 'team', ENG)];
      expect(await marksAfter(LINEAR, 'LINEAR_RUN_QUERY', { team_id: ENG })).toBe(true);
      expect(await marksAfter(LINEAR, 'LINEAR_SEARCH_ISSUES', { team_id: ENG })).toBe(true);
      expect(await marksAfter(LINEAR_B, 'LINEAR_LIST_ISSUES_BY_TEAM_ID', { team_id: ENG })).toBe(
        true
      );
    });

    it('leaves a connection-wide entry as it was, and spends no extra read for it', async () => {
      list = [{ kind: 'connection', connectionId: LINEAR, id: 'ts_wholelinear', addedAt: AT }];
      expect(await marksAfter(LINEAR, 'LINEAR_GET_LINEAR_ISSUE', { issue_id: 'ISS-1' })).toBe(
        false
      );
      expect(await marksAfter(LINEAR, 'LINEAR_SEARCH_ISSUES', { query: 'x' })).toBe(false);
      expect(ran).toEqual(['LINEAR_GET_LINEAR_ISSUE', 'LINEAR_SEARCH_ISSUES']);
    });
  });

  describe('GitHub, by repo', () => {
    it('leaves contents and commits of a trusted private repo unmarked, whatever the ref', async () => {
      list = [narrowed(GITHUB, 'repo', 'acme/garden')];
      const repo = { owner: 'Acme', repo: 'garden' };
      expect(
        await marksAfter(GITHUB, 'GITHUB_GET_REPOSITORY_CONTENT', { ...repo, path: 'README.md' })
      ).toBe(false);
      expect(await marksAfter(GITHUB, 'GITHUB_LIST_COMMITS', { ...repo, sha: 'a1b2c3d4' })).toBe(
        false
      );
      expect(await marksAfter(GITHUB, 'GITHUB_GET_REPOSITORY_CONTENT', { ...repo, x: 1 })).toBe(
        true
      );
    });

    it('keeps issues, pull requests and comments marked, even on a trusted repo', async () => {
      list = [narrowed(GITHUB, 'repo', 'acme/garden'), narrowed(GITHUB, 'repo', 'acme/orchard')];
      for (const name of ['garden', 'orchard']) {
        const repo = { owner: 'acme', repo: name };
        expect(await marksAfter(GITHUB, 'GITHUB_GET_AN_ISSUE', { ...repo, issue_number: 4 })).toBe(
          true
        );
        expect(
          await marksAfter(GITHUB, 'GITHUB_GET_A_PULL_REQUEST', { ...repo, pull_number: 5 })
        ).toBe(true);
        expect(
          await marksAfter(GITHUB, 'GITHUB_LIST_ISSUE_COMMENTS', { ...repo, issue_number: 4 })
        ).toBe(true);
      }
    });

    it("holds a public repo's refs to its own branch and tag names", async () => {
      list = [narrowed(GITHUB, 'repo', 'acme/orchard')];
      const repo = { owner: 'acme', repo: 'orchard' };
      const content = (ref?: string) =>
        marksAfter(GITHUB, 'GITHUB_GET_REPOSITORY_CONTENT', {
          ...repo,
          path: 'docs/a.md',
          ...(ref === undefined ? {} : { ref }),
        });
      expect(await content()).toBe(false);
      expect(await content('main')).toBe(false);
      // A commit id or a pull request ref can reach a fork through the repo's own address.
      expect(await content('a1b2c3d4e5f6')).toBe(true);
      expect(await content('refs/pull/12/head')).toBe(true);
    });

    it('marks a pull request ref, or a path that could leave the repo, even when private', async () => {
      list = [narrowed(GITHUB, 'repo', 'acme/garden')];
      const content = (extra: Record<string, unknown>) =>
        marksAfter(GITHUB, 'GITHUB_GET_REPOSITORY_CONTENT', {
          owner: 'acme',
          repo: 'garden',
          ...extra,
        });
      expect(await content({ path: 'docs/a.md', ref: 'refs/pull/12/head' })).toBe(true);
      expect(await content({ path: '../../acme/shed/contents/a.md' })).toBe(true);
      expect(await content({ path: 'a.md?ref=other' })).toBe(true);
      expect(await content({ path: '/a.md' })).toBe(true);
      expect(await content({ path: 'docs/a.md' })).toBe(false);
    });

    it("marks when the repo's visibility can't be read, or the app names another repo", async () => {
      list = [narrowed(GITHUB, 'repo', 'acme/garden'), narrowed(GITHUB, 'repo', 'acme/shed')];
      repos.delete('acme/garden');
      const read = (name: string) =>
        marksAfter(GITHUB, 'GITHUB_GET_REPOSITORY_CONTENT', { owner: 'acme', repo: name });
      expect(await read('garden')).toBe(true);
      // A renamed repo answers under its new name: the place proved is that one.
      expect(await read('shed')).toBe(true);
    });
  });

  describe('Slack, by channel', () => {
    it("leaves the trusted channel's history unmarked, and marks a search", async () => {
      list = [narrowed(SLACK, 'channel', 'C0GARDEN01')];
      expect(
        await marksAfter(SLACK, 'SLACK_FETCH_CONVERSATION_HISTORY', { channel: 'C0GARDEN01' })
      ).toBe(false);
      expect(
        await marksAfter(SLACK, 'SLACK_FETCH_CONVERSATION_HISTORY', { channel: 'C0ORCHARD1' })
      ).toBe(true);
      expect(
        await marksAfter(SLACK, 'SLACK_SEARCH_MESSAGES', { channel: 'C0GARDEN01', query: 'x' })
      ).toBe(true);
    });
  });
});
