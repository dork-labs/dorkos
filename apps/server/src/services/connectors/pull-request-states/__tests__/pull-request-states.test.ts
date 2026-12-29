/**
 * Whether a list's pull requests are open, merged or closed (DOR-5458), read through the real
 * authorization and the real broker as boot builds it (`createConnectorExecution`), as the owner,
 * under one agent's own Read grant. GitHub is a fake that answers with made-up pull requests.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  connectorUsageAttempts,
  type Db,
} from '@dorkos/db';
import {
  ConnectionIdSchema,
  ConnectorExecutionTargetSchema,
  ConnectorProviderInstanceIdSchema,
} from '@dorkos/shared/connector-schemas';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { logger } from '../../../../lib/logger.js';
import type { ActivityService } from '../../../record/activity/activity-service.js';
import { ConnectorExecutionAuthorizationService } from '../../execution/authorization-service.js';
import { createConnectorExecution } from '../../execution/create-execution.js';
import type { ConnectorExecutionBroker } from '../../execution/execution-broker.js';
import { ConnectorUsageStore } from '../../execution/usage-store.js';
import { mintOwnerReadPrincipal, type OwnerRead } from '../../principal/owner-read-principals.js';
import { ConnectorRegistry } from '../../registry.js';
import { statesIn } from '../github-answer.js';
import { PullRequestStateReader, type PullRequestStateDeps } from '../pull-request-states.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const OTHER_OWNER = { kind: 'local_install', installationId: 'install-b' } as const;
const NOW = '2026-12-28T12:00:00.000Z';
const MINUTE = 60_000;
const REPO = 'example-org/northwind';
const LIST = 'GITHUB_LIST_PULL_REQUESTS';
const ONE = 'GITHUB_GET_A_PULL_REQUEST';
/** Words from GitHub that must never leave the read. */
const MARKER = 'planted-words-from-github';

type Pr = Record<string, unknown>;
/** A pull request as GitHub tells it, with fields the read must drop. */
const pr = (number: number, over: Pr = {}): Pr => ({
  number,
  title: MARKER,
  state: 'open',
  draft: true,
  merged_at: null,
  base: { repo: { full_name: 'Example-Org/Northwind' } },
  ...over,
});
const refs = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${REPO}#${from + i}`);

describe('pull request states', () => {
  let db: Db;
  let broker: ConnectorExecutionBroker;
  let authorization: ConnectorExecutionAuthorizationService;
  let clock: number;
  /** What GitHub was asked, in order: `account LIST` or `account #42`. */
  let sent: string[];
  /** GitHub's answer to one call. */
  let github: (call: { account: string; slug: string; number?: number }) => unknown;
  /** Runs after the broker prepared a call and just before its last check. */
  let beforeSend: () => void;

  function account(id: string, toolkit: string) {
    db.insert(connections)
      .values({
        id,
        providerInstanceId: 'provider-a',
        externalAccountRef: `external-${id}`,
        toolkit,
        label: id,
        status: 'active',
        lifecycleState: 'connected',
        enabled: true,
        grantReconciliationStatus: 'ready',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  }

  function operation(slug: string, toolkit: string) {
    db.insert(connectorOperationRevisions)
      .values({
        id: `rev-${slug}`,
        providerInstanceId: 'provider-a',
        toolkit,
        operationSlug: slug,
        toolkitVersion: 'v1',
        schemaHash: `sha256:${slug}`,
        capabilityClassification: 'read',
        retryPolicy: 'never',
        inputSchemaJson: JSON.stringify({ type: 'object' }),
        discoveredAt: NOW,
      })
      .run();
  }

  function grant(agentId: string, slugs = [LIST, ONE], connectionId = 'github-a') {
    for (const slug of slugs) {
      db.insert(connectionOperationGrants)
        .values({
          id: `grant-${agentId}-${connectionId}-${slug}`,
          subjectType: 'agent',
          subjectId: agentId,
          agentId,
          connectionId,
          operationRevisionId: `rev-${slug}`,
          createdBy: 'operator',
          createdAt: NOW,
        })
        .run();
    }
  }

  beforeEach(() => {
    db = createTestDb();
    clock = Date.parse(NOW);
    sent = [];
    beforeSend = () => {};
    github = ({ slug, number }) =>
      slug === LIST ? { details: [] } : { data: pr(number!, { state: 'open' }) };
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
      custody: 'self-host',
    });
    const registry = new ConnectorRegistry({
      db,
      configuredOwner: { ownerKind: 'local_install', ownerId: OWNER.installationId },
    });
    registry.register(provider, 'material-a');
    account('github-a', 'github');
    account('linear-a', 'linear');
    for (const slug of [LIST, ONE, 'GITHUB_LIST_BRANCHES']) operation(slug, 'github');
    operation('LINEAR_LIST_LINEAR_TEAMS', 'linear');
    authorization = new ConnectorExecutionAuthorizationService(db, registry, {
      ownsAgent: () => true,
    });
    vi.spyOn(provider, 'execute').mockImplementation(async (command) => {
      beforeSend();
      if (!(await command.authorizeDispatch())) {
        // What the real clients answer here.
        return {
          status: 'error',
          code: 'AUTHORITY_CHANGED_BEFORE_DISPATCH',
          message: MARKER,
          retryable: false,
        } as never;
      }
      const slug = command.operation.operationSlug;
      const number = command.arguments.pull_number as number | undefined;
      const from = command.externalAccountRef.replace('external-', '');
      sent.push(`${from} ${number === undefined ? 'LIST' : `#${number}`}`);
      const data = github({ account: from, slug, ...(number === undefined ? {} : { number }) });
      return (
        data === undefined
          ? { status: 'error', code: 'NOT_FOUND', message: MARKER, retryable: false }
          : { status: 'success', data }
      ) as never;
    });
    broker = createConnectorExecution({
      authorization,
      usage: new ConnectorUsageStore(db),
      runtimePrincipals: () => undefined,
      programPrincipals: { revalidate: () => false },
      managedExecutionContexts: { bind: () => {} },
      signIns: { markSignInEnded: () => false },
      activity: {
        emit: async () => undefined,
        listByEventTypes: async () => [],
      } as unknown as ActivityService,
    }).broker;
  });

  const reader = (over: Partial<PullRequestStateDeps> = {}) =>
    new PullRequestStateReader(
      {
        authorization,
        broker,
        db,
        agentIds: () => ['agent-wren', 'agent-ada'],
        agentOfChat: async (chatId) => (chatId === 'chat-wren' ? 'agent-wren' : undefined),
        isLinked: (ref) => ref.startsWith(`${REPO}#`) || ref.startsWith('example-org/second#'),
        ...over,
      },
      () => clock
    );

  describe('what it answers', () => {
    it('says open, merged or closed, with a draft as open, and nothing else', async () => {
      grant('agent-wren');
      const answers: Record<number, Pr> = {
        1: pr(1),
        2: pr(2, { state: 'closed', merged_at: NOW }),
        3: pr(3, { state: 'closed' }),
      };
      github = ({ number }) => ({ response_data: answers[number!] });
      expect(await reader().read(OWNER, refs(1, 3))).toEqual([
        { ref: `${REPO}#1`, state: 'open' },
        { ref: `${REPO}#2`, state: 'merged' },
        { ref: `${REPO}#3`, state: 'closed' },
      ]);
    });

    it('drops an answer for another number or repository, or with a state it does not know', async () => {
      grant('agent-wren');
      const answers: Record<number, unknown> = {
        1: pr(99, { merged_at: NOW }),
        2: pr(2, { merged_at: NOW, base: { repo: { full_name: 'example-org/renamed' } } }),
        3: pr(3, { state: MARKER }),
        4: MARKER,
      };
      github = ({ number }) => answers[number!];
      expect(await reader().read(OWNER, refs(1, 4))).toEqual([]);
    });

    it('takes only a number it asked for, and only the three states, from a list', () => {
      const list = { details: [pr(1), pr(2), pr(3, { state: MARKER }), { title: MARKER }] };
      expect([...statesIn(list, REPO, new Set([1, 3]))]).toEqual([[1, 'open']]);
    });

    it('leaves out what GitHub refuses, and never logs its words', async () => {
      grant('agent-wren');
      github = ({ number }) => (number === 1 ? undefined : pr(number!));
      const logs = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
        vi.spyOn(logger, level)
      );
      const states = await reader().read(OWNER, refs(1, 2));
      expect(states).toEqual([{ ref: `${REPO}#2`, state: 'open' }]);
      expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(MARKER);
    });

    it('asks only about linked pull requests that name a repository, each once', async () => {
      grant('agent-wren');
      const asked = [
        `Example-Org/NORTHWIND#1`,
        `${REPO}#1`,
        '#42',
        '../x#1',
        'nope',
        'else/where#3',
      ];
      expect(await reader().read(OWNER, asked)).toEqual([{ ref: `${REPO}#1`, state: 'open' }]);
      expect(sent).toEqual(['github-a #1']);
      const checked = vi.fn(() => true);
      await reader({ isLinked: checked }).read(OWNER, ['#42', '../x#1']);
      expect(checked).not.toHaveBeenCalled();
    });
  });

  describe('whose access it uses', () => {
    it('sends nothing when no agent has Read, and sees a new grant at once', async () => {
      const states = reader();
      expect(await states.read(OWNER, refs(1, 1))).toEqual([]);
      expect(sent).toEqual([]);
      grant('agent-wren');
      expect(await states.read(OWNER, refs(1, 1))).toHaveLength(1);
    });

    it('uses the list’s own agent first, then another that has it, and records both', async () => {
      grant('agent-ada');
      grant('agent-wren');
      const agentsUsed = () =>
        db
          .select()
          .from(connectorUsageAttempts)
          .all()
          .map(({ actorKind, agentId }) => [actorKind, agentId]);
      await reader().read(OWNER, refs(1, 1), { chatId: 'chat-wren' });
      expect(agentsUsed()).toEqual([['operator', 'agent-wren']]);
      db.delete(connectionOperationGrants).run();
      grant('agent-ada');
      await reader().read(OWNER, refs(1, 1), { agentId: 'agent-wren' });
      expect(agentsUsed()).toContainEqual(['operator', 'agent-ada']);
    });

    it('sends nothing when the grant goes away just before the send', async () => {
      grant('agent-wren');
      const states = reader();
      beforeSend = () => db.delete(connectionOperationGrants).run();
      expect(await states.read(OWNER, refs(1, 1))).toEqual([]);
      expect(sent).toEqual([]);
    });

    it('never runs a paid read', async () => {
      grant('agent-wren');
      const paid: PullRequestStateDeps['authorization'] = {
        prepare: async (input) => {
          const prepared = await authorization.prepare(input);
          return { ...prepared, operation: { ...prepared.operation, toolkit: 'apify' } };
        },
      };
      expect(await reader({ authorization: paid }).read(OWNER, refs(1, 1))).toEqual([]);
      expect(sent).toEqual([]);
    });

    it('tries the owner’s next GitHub account when the first can’t see the repository', async () => {
      account('github-b', 'github');
      grant('agent-wren');
      grant('agent-wren', [LIST, ONE], 'github-b');
      github = ({ account: from, number }) => (from === 'github-b' ? pr(number!) : undefined);
      expect(await reader().read(OWNER, refs(1, 3))).toHaveLength(3);
      expect(sent).toEqual(['github-a #1', 'github-b #1', 'github-b #2', 'github-b #3']);
    });

    it('keeps each owner’s answers apart', async () => {
      grant('agent-wren');
      const states = reader();
      expect(await states.read(OWNER, refs(1, 1))).toHaveLength(1);
      expect(await states.read(OTHER_OWNER, refs(1, 1))).toEqual([]);
    });
  });

  describe('how little it asks', () => {
    beforeEach(() => grant('agent-wren'));

    it('reads ten one by one, and never lists for them', async () => {
      expect(await reader().read(OWNER, refs(1, 10))).toHaveLength(10);
      expect(sent).toHaveLength(10);
      expect(sent).not.toContain('github-a LIST');
    });

    it('lists once for more than ten, then reads at most ten that the list missed', async () => {
      const states = reader();
      github = ({ slug, number }) =>
        slug === LIST
          ? { details: Array.from({ length: 25 }, (_, i) => pr(i + 1, { merged_at: NOW })) }
          : pr(number!);
      expect(await states.read(OWNER, refs(1, 50))).toHaveLength(35);
      expect(sent[0]).toBe('github-a LIST');
      expect(sent).toHaveLength(11);
      // The next look reads ten more of the fifteen left, without listing again so soon.
      sent = [];
      expect(await states.read(OWNER, refs(1, 50))).toHaveLength(45);
      expect(sent).toHaveLength(10);
      expect(sent).not.toContain('github-a LIST');
    });

    it('waits to list again only after a list was sent', async () => {
      const states = reader();
      db.delete(connectionOperationGrants).run();
      await states.read(OWNER, refs(1, 11)); // Nobody has Read.
      grant('agent-wren');
      beforeSend = () => db.delete(connectionOperationGrants).run();
      await states.read(OWNER, refs(1, 11)); // Read ends just before the send.
      expect(sent).toEqual([]);
      beforeSend = () => {};
      grant('agent-wren');
      await states.read(OWNER, refs(1, 11));
      expect(sent[0]).toBe('github-a LIST');
    });

    it('keeps a merged one for good, an open one two minutes, and a failure five', async () => {
      const states = reader();
      const answers: Record<number, unknown> = { 1: pr(1, { merged_at: NOW }), 2: pr(2) };
      github = ({ number }) => answers[number!];
      const ask = async () => {
        sent = [];
        await states.read(OWNER, refs(1, 3));
        return sent;
      };
      expect(await ask()).toHaveLength(3);
      clock += MINUTE;
      expect(await ask()).toEqual([]);
      clock += 2 * MINUTE;
      expect(await ask()).toEqual(['github-a #2']);
      clock += 3 * MINUTE;
      expect(await ask()).toEqual(['github-a #2', 'github-a #3']);
    });

    it('shares one read between two windows', async () => {
      const states = reader();
      const [first, second] = await Promise.all([
        states.read(OWNER, refs(1, 3)),
        states.read(OWNER, refs(1, 3)),
      ]);
      expect(first).toEqual(second);
      expect(first).toHaveLength(3);
      expect(sent).toHaveLength(3);
    });

    it('stops at sixty calls an hour, and at three repositories a look', async () => {
      const states = reader({ isLinked: () => true });
      const repos = ['a', 'b', 'c', 'd'].map((name) => `example-org/${name}#1`);
      github = ({ number }) => ({ number, state: 'open' });
      expect(await states.read(OWNER, repos)).toHaveLength(3);
      for (let look = 0; look < 8; look += 1) {
        await states.read(OWNER, refs(look * 10 + 1, look * 10 + 10));
      }
      expect(sent).toHaveLength(60);
      clock += 61 * MINUTE;
      await states.read(OWNER, refs(200, 200));
      expect(sent).toHaveLength(61);
    });
  });

  // The broker runs an owner principal only for the operations it was minted for.
  it.each<[OwnerRead, string, string, 'connectors.execute_read' | 'connectors.execute_write']>([
    ['pull-request-states', 'LINEAR_LIST_LINEAR_TEAMS', 'linear-a', 'connectors.execute_read'],
    ['pull-request-states', 'GITHUB_LIST_BRANCHES', 'github-a', 'connectors.execute_read'],
    ['pull-request-states', ONE, 'github-a', 'connectors.execute_write'],
    ['linear-teams', ONE, 'github-a', 'connectors.execute_read'],
    ['linear-teams', 'LINEAR_LIST_LINEAR_TEAMS', 'linear-a', 'connectors.execute_write'],
  ])('the broker refuses a %s principal on %s', async (read, slug, connectionId, capabilityId) => {
    grant('agent-wren', [slug], connectionId);
    const principal = mintOwnerReadPrincipal(OWNER, read);
    const target = ConnectorExecutionTargetSchema.parse({
      connectionId: ConnectionIdSchema.parse(connectionId),
      operationRevisionId: `rev-${slug}`,
      arguments: {},
    });
    const call = { target, principal, requestedAgentId: 'agent-wren' };
    const prepared = await authorization.prepare({
      ...call,
      capabilityId: 'connectors.execute_read',
    });
    await expect(
      broker.execute({
        ...call,
        capabilityId,
        authorityBinding: prepared.authorityBinding,
        surface: 'rest',
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ payload: { code: 'CONNECTOR_CALLER_UNSUPPORTED' } });
    expect(sent).toEqual([]);
  });
});
