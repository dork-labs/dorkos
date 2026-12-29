/**
 * The real adapter against a fixture space over HTTP: a request that adds, recovers or rotates an
 * agent says that who can wake the owner's agents is set only when a pick is saved, read fresh for each
 * request. The fixture answers whatever headers it gets, as a space that doesn't ask does.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import {
  COMMUNITY_WAKE_CHOICE_HEADER,
  COMMUNITY_WAKE_CHOICE_SET,
} from '@dorkos/shared/community-wire';
import { createTestDb } from '@dorkos/test-utils/db';
import { CommunityAgentEnrollmentStore } from '../agent-enrollment-store.js';
import { RemoteConnectionStore } from '../connection-store.js';
import { RemoteCommunityAdapter } from '../remote-community-adapter.js';

const OWNER = 'owner-author';
const AGENT = { agentId: 'local-scout', displayName: 'Scout' };
const communityId = randomUUID();
const ownerMemberId = randomUUID();
const agentMemberId = randomUUID();
const base = `/api/v1/communities/${communityId}`;

/** Each agent request that arrived: its path, and the wake-choice header it carried. */
let asked: [path: string, header: string | undefined][] = [];
let server: Server;
let directory: string;
let official: boolean;
let store: RemoteConnectionStore;
let ref: CommunityRef;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '').slice(base.length);
    req.resume();
    if (req.method === 'POST')
      asked.push([path, req.headers[COMMUNITY_WAKE_CHOICE_HEADER] as string | undefined]);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        token: 'agent-key',
        agent: {
          memberId: agentMemberId,
          displayName: 'Scout',
          handle: 'scout',
          ownerMemberId,
          active: true,
        },
      })
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  directory = await mkdtemp(join(tmpdir(), 'wake-choice-header-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  asked = [];
  official = false;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture has no port');
  store = new RemoteConnectionStore(directory, undefined, () => official);
  ref = randomUUID() as CommunityRef;
  await store.addPending(
    {
      ref,
      ownerKey: OWNER,
      remoteCommunityId: communityId,
      label: 'Fixture space',
      pinnedOrigin: `http://127.0.0.1:${address.port}`,
      pairingId: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    'verifier'
  );
  const capabilities = { read: true, post: true, enrollAgent: true, stream: true };
  await store.complete(ref, OWNER, ownerMemberId, 'grant', {
    state: 'verified',
    effective: capabilities,
    lastKnown: { lifecycle: 'active', capabilities, verifiedAt: new Date().toISOString() },
  });
});

/** Add an agent, recover one this app has no record of, and rotate one it has. */
async function addRecoverRotate(): Promise<(string | undefined)[]> {
  asked = [];
  const enrollments = new CommunityAgentEnrollmentStore(createTestDb());
  await new RemoteCommunityAdapter(ref, OWNER, store).admitAgent(AGENT);
  const adapter = new RemoteCommunityAdapter(ref, OWNER, store, enrollments);
  await adapter.recoverAgent(AGENT);
  await adapter.recoverAgent(AGENT);
  expect(asked.map(([path]) => path)).toEqual([
    '/agents',
    '/agents/recover',
    `/agents/${agentMemberId}/rotate`,
  ]);
  return asked.map(([, header]) => header);
}

describe('the wake-choice header', () => {
  const SENT = Array<string>(3).fill(COMMUNITY_WAKE_CHOICE_SET);
  const NOT_SENT = Array<undefined>(3).fill(undefined);

  it('is sent once a choice of any value is saved, and not before', async () => {
    expect(await addRecoverRotate()).toEqual(NOT_SENT);
    await store.setWakeAgentsFrom(ref, OWNER, 'members');
    expect(await addRecoverRotate()).toEqual(SENT);
  });

  it('is not sent for a default, even where only the owner can wake them', async () => {
    official = true;
    expect(await addRecoverRotate()).toEqual(NOT_SENT);
  });

  it('is left out when the setting can’t be read', async () => {
    await store.setWakeAgentsFrom(ref, OWNER, 'me');
    vi.spyOn(store, 'wakeSettings').mockRejectedValue(new Error('disk busy'));
    expect(await addRecoverRotate()).toEqual(NOT_SENT);
  });
});
