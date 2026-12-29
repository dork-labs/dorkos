/**
 * An open space asks that who can wake the person's agents has been set for this connection
 * before it adds, recovers or rotates one. The app says so with a request header. An
 * invite-only space does not ask, and removing an agent never does.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_WAKE_CHOICE_HEADER,
  COMMUNITY_WAKE_CHOICE_SET,
} from '@dorkos/shared/community-wire';
import { CommunityAgentEnrollmentStore } from '../../communities/remote/agent-enrollment-store.js';
import { communityRefusal } from '../../communities/remote/community-refusal.js';
import { RemoteConnectionStore } from '../../communities/remote/connection-store.js';
import { RemoteCommunityAdapter } from '../../communities/remote/remote-community-adapter.js';
import {
  bootstrapHost,
  expectStatus,
  pairInstall,
  startTenancyHarness,
  type TenancyHarness,
} from './tenancy-test-harness.js';

const CHOSEN = { [COMMUNITY_WAKE_CHOICE_HEADER]: COMMUNITY_WAKE_CHOICE_SET };

let h: TenancyHarness;
let communityId = '';
let grant = '';

interface Enrolled {
  token: string;
  agent: { memberId: string };
}

const agents = () => `/api/v1/communities/${communityId}/agents`;

const add = (localAgentId: string, headers?: Record<string, string>) =>
  h.call(agents(), { bearer: grant, headers, body: { localAgentId, displayName: 'Researcher' } });

const recover = (localAgentId: string, headers?: Record<string, string>) =>
  h.call(`${agents()}/recover`, {
    bearer: grant,
    headers,
    body: { localAgentId, displayName: 'Researcher' },
  });

const rotate = (agentId: string, headers?: Record<string, string>) =>
  h.call(`${agents()}/${agentId}/rotate`, { bearer: grant, headers, body: {} });

async function enrolled(response: Response, status: number, step: string): Promise<Enrolled> {
  return (await (await expectStatus(response, status, step)).json()) as Enrolled;
}

/** The status an agent's own credential gets when it reads the space. */
async function readsWith(agentToken: string): Promise<number> {
  return (await h.call(`/api/v1/communities/${communityId}/channels`, { bearer: agentToken }))
    .status;
}

async function expectWakeChoiceRefusal(response: Response) {
  expect(response.status).toBe(403);
  expect((await response.json()).code).toBe('AGENT_WAKE_CHOICE_REQUIRED');
}

/** Set the policy in the database: opening a space over HTTP also needs single sign-on. */
async function setPolicy(policy: 'open' | 'invite_only') {
  await h.pool.query('UPDATE communities SET admission_policy=$2 WHERE id=$1', [
    communityId,
    policy,
  ]);
}

beforeAll(async () => {
  h = await startTenancyHarness('open_agents');
  const host = await bootstrapHost(h, 'Owner', 'owner@open-agents.test');
  communityId = host.communityId;
  grant = await pairInstall(h, communityId, host.cookie);
});

afterAll(async () => {
  await h?.close();
});

describe('an open space', () => {
  beforeAll(() => setPolicy('open'));

  it('adds an agent only when the request carries the wake choice', async () => {
    // Purpose: fails if the check is missing, or accepts any value of the header.
    await expectWakeChoiceRefusal(await add('adder'));
    await expectWakeChoiceRefusal(await add('adder', { [COMMUNITY_WAKE_CHOICE_HEADER]: 'unset' }));
    const added = await enrolled(await add('adder', CHOSEN), 201, 'add');
    expect(await readsWith(added.token)).toBe(200);
  });

  it.each([
    ['recover', (_agentId: string, headers?: typeof CHOSEN) => recover('recover', headers)],
    ['rotate', (agentId: string, headers?: typeof CHOSEN) => rotate(agentId, headers)],
  ] as const)('refuses to %s without it, and the agent’s key keeps working', async (name, ask) => {
    // Purpose: fails if the check is missing, or runs after the current key was revoked.
    const first = await enrolled(await add(name, CHOSEN), 201, 'add');
    await expectWakeChoiceRefusal(await ask(first.agent.memberId));
    expect(await readsWith(first.token)).toBe(200);

    const second = await enrolled(await ask(first.agent.memberId, CHOSEN), 200, name);
    expect(second.agent.memberId).toBe(first.agent.memberId);
    expect(await readsWith(second.token)).toBe(200);
    expect(await readsWith(first.token)).toBe(401);
  });

  it('lists and removes an agent without it', async () => {
    // Purpose: fails if the check reaches anything but adding, recovering and rotating.
    const { agent } = await enrolled(await add('leaver', CHOSEN), 201, 'add');
    await expectStatus(await h.call(agents(), { bearer: grant }), 200, 'list');
    await expectStatus(
      await h.call(`${agents()}/${agent.memberId}`, { method: 'DELETE', bearer: grant }),
      204,
      'remove'
    );
  });
});

describe('a space that is opening', () => {
  it('goes by the policy that holds when the agent would be added', async () => {
    // Purpose: fails if the policy is read before the transaction that adds the agent, where a
    // change that commits in between is missed.
    await setPolicy('invite_only');
    const opening = await h.pool.connect();
    try {
      await opening.query('BEGIN');
      await opening.query("UPDATE communities SET admission_policy='open' WHERE id=$1", [
        communityId,
      ]);
      const asked = add('during-opening');
      await expect
        .poll(async () => {
          const waiting = await h.pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"
          );
          return waiting.rowCount;
        })
        .toBeGreaterThan(0);
      await opening.query('COMMIT');
      await expectWakeChoiceRefusal(await asked);
    } finally {
      await opening.query('ROLLBACK');
      opening.release();
    }
  });
});

describe('an invite-only space', () => {
  beforeAll(() => setPolicy('invite_only'));

  it.each([
    ['without', undefined],
    ['with', CHOSEN],
  ])('adds, recovers and rotates an agent %s the wake choice', async (label, headers) => {
    // Purpose: fails if the check applies to a space that is not open.
    const { agent } = await enrolled(await add(`invited-${label}`, headers), 201, 'add');
    await enrolled(await recover(`invited-${label}`, headers), 200, 'recover');
    await enrolled(await rotate(agent.memberId, headers), 200, 'rotate');
  });
});

describe('the DorkOS app', () => {
  const OWNER = 'owner-author';
  let directory = '';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'open-space-app-'));
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));

  /** This app's own connection to the space, with nobody picked yet, and its adapter. */
  async function connect() {
    const store = new RemoteConnectionStore(directory);
    const ref = `remote_${randomUUID()}` as CommunityRef;
    await store.addPending(
      {
        ref,
        ownerKey: OWNER,
        remoteCommunityId: communityId,
        label: 'Open agents',
        pinnedOrigin: new URL(h.baseUrl).origin,
        pairingId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      randomUUID()
    );
    const capabilities = { read: true, post: true, enrollAgent: true, stream: true };
    await store.complete(ref, OWNER, randomUUID(), grant, {
      state: 'verified',
      effective: capabilities,
      lastKnown: { lifecycle: 'active', capabilities, verifiedAt: new Date().toISOString() },
    });
    const db = createDb(':memory:');
    runMigrations(db);
    const enrollments = new CommunityAgentEnrollmentStore(db);
    return { store, ref, adapter: new RemoteCommunityAdapter(ref, OWNER, store, enrollments) };
  }

  it('adds an agent to an open space once its owner has picked, and says so until then', async () => {
    // Purpose: fails if the app and the space disagree on the header or on the refusal's code.
    await setPolicy('open');
    const { store, ref, adapter } = await connect();
    const agent = { agentId: 'app-open', displayName: 'Researcher' };

    const refused = await adapter.recoverAgent(agent).catch((error: unknown) => error);
    expect(communityRefusal(refused, 'enroll-agent')?.code).toBe('space_wake_choice_required');

    await store.setWakeAgentsFrom(ref, OWNER, 'members');
    const added = await adapter.recoverAgent(agent);
    // The second time this app knows the agent, so its key is rotated.
    expect((await adapter.recoverAgent(agent)).memberId).toBe(added.memberId);
  });

  it('adds an agent with nobody picked where the space does not ask', async () => {
    await setPolicy('invite_only');
    const { adapter } = await connect();
    const added = await adapter.recoverAgent({ agentId: 'app-invited', displayName: 'Researcher' });
    expect(added.kind).toBe('agent');
  });
});
