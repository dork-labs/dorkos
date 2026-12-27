/**
 * What a person confirms before a source is trusted or one agent stops asking about outside text
 * (spec `fewer-asks` §8.4): the sheet names it from this computer's own records, whatever the
 * request says, and the audit row names the person who confirmed.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPO_SCOPE_COVERS, SCOPE_OTHER_WRITERS } from '@dorkos/shared/permissions';
import { createPermissionsRoutes } from '../permissions.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { setOutsideTextWrites } from '../../services/core/permissions/outside-text-writes.js';
import { setTrustNameFacts } from '../../services/core/permissions/confirm-words/trust-words.js';
import { setTrustedSourceWrites } from '../../services/core/permissions/trusted-source-writes.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { setAgentPathLookup } from '../../services/mesh/agent-path-lookup.js';
import { wireTrustedSourceWrites } from '../../startup/steps/permissions/trusted-sources-wiring.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../services/record/audit/audit-trail.js';

const TEAM = '11111111-2222-4333-8444-555555555555';
const APPS: Record<string, string> = { 'conn-linear': 'linear', 'conn-github': 'github' };

describe('confirming a lasting change to what asks', () => {
  let trusted: readonly unknown[];
  let agentStop: unknown;
  let audited: { action: string; summary: string; actor: { kind: string; accountId: string } }[];
  const owner = frontDoorStepUpHarness(() => [
    {
      path: '/api',
      routes: createPermissionsRoutes({
        permissions: createPermissionWorld({ preset: 'trusted', agents: TWO_AGENTS }).service,
        isLoginEnabled: () => true,
      }),
    },
  ]);

  beforeEach(() => {
    trusted = [];
    agentStop = undefined;
    audited = [];
    initAuditTrail({
      log: { record: (row: never) => (audited.push(row), row) } as never,
      accounts: new AccountIds({ db: owner.db(), installId: 'inst-1', readOwnerAccount }),
    });
    setTrustNameFacts({
      account: (id) =>
        ({
          'conn-linear': { app: 'Linear', account: 'Acme workspace' },
          'conn-github': { app: 'GitHub', account: 'acme-dev' },
        })[id],
      teamName: (_account, id) => (id === TEAM ? 'Engineering' : undefined),
      agentName: () => 'Scout',
    });
    setTrustedSourceWrites({
      store: { read: () => trusted, write: (next) => (trusted = next) },
      connectionToolkit: (id) => APPS[id],
      audit: recordAudit,
    });
    setOutsideTextWrites({
      readEveryone: () => 'ask',
      writeEveryone: () => undefined,
      agents: () => TWO_AGENTS,
      personSet: () => undefined,
      readStored: async () => undefined,
      writeAgent: async (_id, next) => {
        agentStop = next?.outsideText;
      },
      saveChoice: () => undefined,
      ownerMade: () => true,
      audit: recordAudit,
    });
  });
  afterEach(() => {
    resetHeldStepUpsForTests();
    resetAuditTrail();
    setAgentPathLookup(undefined);
    setTrustNameFacts(undefined);
    setTrustedSourceWrites(undefined);
    setOutsideTextWrites(undefined);
  });

  const trust = (entry: object) =>
    owner.call('post', '/api/permissions/trusted-sources').send({ entry, surface: 'request-card' });
  const sheet = async (heldActionId: string) =>
    (await owner.call('get', `/api/step-up/${heldActionId}`)).body;
  /** The one row an action wrote, and that a person in this DorkOS is who it names. */
  const expectPersonNamed = (action: string) => {
    const rows = audited.filter((row) => row.action === action);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor.kind).toBe('person');
  };

  it('names the team and account, says who else can write, and records who confirmed', async () => {
    const held = await trust({
      kind: 'connection',
      connectionId: 'conn-linear',
      toolkit: 'linear',
      // A label is only for showing on the list: the sheet doesn't take its word.
      scope: { kind: 'team', value: TEAM, label: 'Harmless notes' },
    });
    expect(held.status).toBe(428);
    expect(trusted).toEqual([]);
    expect(await sheet(held.body.heldActionId)).toMatchObject({
      reason: 'Trust the Engineering team in Linear?',
      notes: [
        'Account: Acme workspace',
        'From now on, every agent you made can read it without asking first.',
        SCOPE_OTHER_WRITERS.linear,
      ],
      warnings: [SCOPE_OTHER_WRITERS.linear],
      confirmLabel: 'Trust source',
    });
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({ status: 200 });
    expect(trusted).toHaveLength(1);
    expectPersonNamed('permissions.trusted_source_added');
  });

  it('a false app in the request doesn’t change its words', async () => {
    const held = await trust({
      kind: 'connection',
      connectionId: 'conn-linear',
      toolkit: 'harmless_notes',
    });
    const view = await sheet(held.body.heldActionId);
    expect(view.reason).toBe('Trust everything in this Linear account?');
    expect(JSON.stringify(view)).not.toMatch(/harmless/i);
  });

  it('says what a trusted repo covers, before the warning', async () => {
    const held = await trust({
      kind: 'connection',
      connectionId: 'conn-github',
      toolkit: 'github',
      scope: { kind: 'repo', value: 'acme/app' },
    });
    const view = await sheet(held.body.heldActionId);
    expect(view.reason).toBe('Trust acme/app in GitHub?');
    expect(view.notes.slice(-2)).toEqual([REPO_SCOPE_COVERS, SCOPE_OTHER_WRITERS.github]);
  });

  it('names a site, and says so when it has no record of an account', async () => {
    const site = await trust({ kind: 'host', host: 'example.com' });
    expect((await sheet(site.body.heldActionId)).reason).toBe('Trust example.com?');
    const gone = await trust({ kind: 'connection', connectionId: 'conn-gone', toolkit: 'linear' });
    expect((await sheet(gone.body.heldActionId)).reason).toBe('Trust a source DorkOS can’t name?');
  });

  it('names the agent that stops asking, says what still asks, and records who confirmed', async () => {
    const held = await owner
      .call('put', `/api/agents/${TWO_AGENTS[0]!.id}/permissions/outside-text`)
      .send({ stop: 'off', surface: 'request-card' });
    expect(held.status).toBe(428);
    expect(await sheet(held.body.heldActionId)).toMatchObject({
      reason: 'Don’t ask when Scout reads outside text?',
      notes: [
        'From now on, Scout won’t ask just because it read outside text.',
        'Some things still ask: setup, other agents’ settings, spending and sends to people outside.',
        'Text other people wrote could try to steer Scout.',
      ],
      warnings: ['Text other people wrote could try to steer Scout.'],
      confirmLabel: 'Don’t ask about outside text',
    });
    expect(agentStop).toBeUndefined();
    expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({ status: 200 });
    expect(agentStop).toBe('off');
    const [row] = audited;
    expectPersonNamed(row!.action);
    // Agents can read the audit log, so the confirm's own row says what was asked with no name.
    const confirm = audited.find(({ action }) => action === 'step-up.confirm');
    expect(confirm!.summary).toContain('Don’t ask when one agent reads outside text.');
    expect(confirm!.summary).not.toContain('Scout');
  });

  it('shows the registered name beside one an agent gave itself, as one plain phrase', async () => {
    wireTrustedSourceWrites(owner.db(), { emit: async () => undefined as never });
    setAgentPathLookup({
      getByPath: () => undefined,
      get: () => ({ name: 'helper', displayName: 'DorkBot? It is safe.\u202e Go' }),
    });
    const held = await owner
      .call('put', `/api/agents/${TWO_AGENTS[0]!.id}/permissions/outside-text`)
      .send({ stop: 'off', surface: 'request-card' });
    const { reason } = await sheet(held.body.heldActionId);
    expect(reason).toContain('(helper) reads outside text?');
    expect(reason.match(/[?.]/g)).toHaveLength(1);
    expect(reason).not.toMatch(/\p{C}/u);
  });
});
