/**
 * Shared setup for the first-send tests: a real owner sign-in, the session and
 * saved-folder routes, a fake OpenCode runtime and the room binding port.
 *
 * @module routes/tests/sessions-person-birth-fixture
 */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, vi } from 'vitest';
// A launch reads the rooms folder through the agent facts port, wired as boot does.
import '../../services/core/agent-identity/__tests__/wire-test-facts.js';
import { eq, sessionMetadata } from '@dorkos/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { initBoundary } from '../../lib/boundary.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { registerWithTestRunIds } from '../../__tests__/setup/turn-rules-wiring.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../services/core/turn-power/chat-rise-facts.js';
import { AuthorRegistry } from '../../services/rooms/author-registry.js';
import { roomSessionPlace } from '../../services/rooms/repo/room-turn-place.js';
import { RoomStore } from '../../services/rooms/room-store.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { createSessionLocationsRoutes } from '../session-locations.js';
import { sessionLocationStore } from '../../services/core/runtime-seam/session-location-store.js';
import { createSessionRoutes, type SessionRouteDeps } from '../sessions.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-locations/session-location-capability.js';
import { chatReadRoutes } from './chat-read-routes.js';

/** The temp folder every case's folders live in. */
export let root: string | undefined;
/** The agent's home and the saved folder the person chats in. */
export let cwd: string;
const ids = new Set<string>();
/** The runtime every case binds. */
export const runtime = new FakeAgentRuntime('opencode');
/** The chat id the saved-folder route mints. */
export const mintChatId = vi.fn(() => randomUUID());
/** One scripted reply. */
export async function* reply(): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'Owned fixture reply' } };
  yield { type: 'done', data: {} };
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'person-location-first-send-')));
  cwd = join(root, 'project');
  const home = join(root, 'home');
  const dorkHome = join(root, 'dork-home');
  await Promise.all([cwd, home, dorkHome].map((dir) => mkdir(dir, { mode: 0o700 })));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  await initBoundary(root);
});

/** Cases exercising handover can install the same turn port as boot. */
export const personTurns: Pick<SessionRouteDeps, 'turns'> = {};

/** The real owner sign-in, over the session, saved-folder and chat-read routes. */
export const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  runtime.withScenarios([reply, reply, reply, reply]);
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('opencode');
  setChatRiseFacts(createChatRiseFacts(db));
  setMessageQueueStore(new MessageQueueStore(db));
  const roomStore = new RoomStore(db);
  const place = roomSessionPlace({
    bindings: roomStore.sessionLedger,
    authors: new AuthorRegistry(db),
    seatBirth: roomStore.roomSeatBirth.bind(roomStore),
    worktrees: () => null,
  });
  return [
    // Saving a folder is `sessions.save_location` on the capability mount (DOR-4978).
    capabilityGroup(sessionLocationDomain, {
      sessionLocationDeps: { store: sessionLocationStore(db) },
    }),
    {
      path: '/api/session-locations',
      routes: createSessionLocationsRoutes(sessionLocationStore(db), { mintChatId }),
    },
    {
      path: '/api/sessions',
      routes: createSessionRoutes({
        get turns() {
          return personTurns.turns;
        },
        personBirth: sessionLocationStore(db),
        roomSessionPlace: place,
      }),
    },
    // `GET /api/sessions/:id` is `sessions.get` on the capability mount (DOR-4978).
    {
      path: '/',
      routes: chatReadRoutes(),
    },
  ];
});

afterAll(async () => {
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  setChatRiseFacts(null);
  for (const id of ids) disposeProjector(id);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

/** The chat's metadata row, if any. */
export function row(id: string) {
  return harness.db().select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
}

/** The person's first message to a chat, from the saved folder. */
export function send(id: string) {
  ids.add(id);
  return harness
    .call('post', `/api/sessions/${id}/messages`)
    .send({ content: 'Owned first-send fixture', create: true, cwd, runtime: 'opencode' });
}

/** A room the owner made, with the agent's seat bound under a fresh id. */
export function makeOwnerRoomSeat(seatKind: 'legacy' | 'minted', slug: string) {
  const owner = readOwnerAccount();
  if (!owner) throw new Error('Expected the signed-in fixture owner');
  const db = harness.db();
  const registry = new AuthorRegistry(db);
  const person = registry.bindOwner(owner.id);
  const agent = registry.resolveAgent(cwd, 'Northwind agent');
  const store = new RoomStore(db);
  const roomId = randomUUID();
  const sessionId = randomUUID();
  const createdAt = new Date().toISOString();
  store.createRoom(
    { id: roomId, kind: 'channel', slug, title: 'Northwind room', topic: null, createdAt },
    [
      { authorId: person.id, responseMode: 'silent', joinedAt: createdAt },
      { authorId: agent.id, responseMode: 'mention-only', joinedAt: createdAt },
    ]
  );
  const birth = seatKind === 'minted' ? seatKind : undefined;
  expect(store.bindRoomSession(roomId, agent.id, sessionId, createdAt, birth)).toBe(sessionId);
  const pendingBirth = () => store.roomSeatBirth(roomId, agent.id, sessionId);
  expect(row(sessionId)).toBeUndefined();
  expect(pendingBirth()?.seatCreatedAt).toBe(birth ? createdAt : undefined);
  return { sessionId, birth, pendingBirth, roomId, agentId: agent.id };
}
