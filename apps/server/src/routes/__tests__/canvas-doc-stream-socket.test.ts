/**
 * The document stream through a real room socket subscribe (DOR-5627, after
 * #4984): the legacy MCP key and an approval retry, each with today's answer.
 *
 * The upgrade runs the real credential gate (`authorizeStreamUpgrade`), the
 * real room route (`roomEventsRoute`) and its delivery, and the document
 * stream boot installs (`setDocScopeNotificationsFactory` over
 * `DocChannelHttp.actor` at read), so the caller the stream names is the
 * document channel's own answer for the upgrade's facts.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import type { StreamFrame } from '@dorkos/shared/stream-socket';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import { roomEventsRoute } from '../room-events-socket.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { RoomRepoStore } from '../../services/rooms/repo/room-repo-store.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';
import { authorizeStreamUpgrade } from '../../services/core/streams/stream-upgrade-auth.js';
import { upgradeRequestFacts } from '../../http/request-facts.js';
import { resolveAgentIdentityFromHeaders } from '../../middleware/agent-identity.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { getAuth, initAuth, readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markLegacyMcpKey } from '../../services/core/auth/programs/credential-marks.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import {
  composeDocChannelHttp,
  wireCallerLookups,
} from '../../services/canvas/doc-channel/__tests__/doc-channel-http.js';
import { DocChannelLiveBuffer } from '../../services/canvas/doc-channel/streams/live-buffer.js';
import { DocScopeStream } from '../../services/canvas/doc-channel/streams/scope-stream.js';
import { setDocScopeNotificationsFactory } from '../../services/canvas/doc-channel/streams/registry.js';
import type { DocChannelActor } from '../../services/canvas/doc-channel/authorization.js';
import { initBoundary } from '../../lib/boundary.js';
// The person gate the upgrade's credential gate asks, wired as boot does.
import '../../startup/__tests__/wire-person-gate.js';
import '../../__tests__/wire-member-directory.js';

const OWNER = { email: 'owner' + '@' + 'doc-stream.example.test', password: 'made-up-staple' };

/** What the room's door tells a caller that can't use rooms. */
const CANNOT_USE_ROOMS = 'This call can’t use rooms. Sign in, or use an API key from Settings.';

/** A socket the room route writes frames to. */
class SocketProbe extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  readonly frames: StreamFrame[] = [];
  send(payload: string) {
    this.frames.push(JSON.parse(payload));
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

let dir: string;
let db: Db;
let roomId: string;
let undoLookups: () => void;
const keys = { legacy: '' };
const sockets: SocketProbe[] = [];
/** What the document stream named for each subscriber, or why it refused. */
const named: string[] = [];

/**
 * Subscribe to the room's stream from this computer, as the upgrade router
 * does: the credential gate, then the room route, then its delivery.
 */
async function subscribe(headers: Record<string, string>) {
  named.length = 0;
  const upgrade = {
    headers: { host: 'localhost:4242', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
  const gate = await authorizeStreamUpgrade(upgrade, resolveAgentIdentityFromHeaders);
  if (!gate.ok) return { gate: gate.status };
  const path = `/api/rooms/${roomId}/events`;
  const decision = await roomEventsRoute.authorize({
    url: new URL(`http://localhost${path}`),
    headers: upgrade.headers,
    match: /^\/api\/rooms\/([^/]+)\/events$/.exec(path)!,
    locals: gate.locals,
    facts: upgradeRequestFacts(upgrade, gate.locals),
  });
  if (!decision.ok) return { room: decision.status, message: decision.message };
  const socket = new SocketProbe();
  sockets.push(socket);
  decision.open(socket as unknown as WebSocket);
  await vi.waitFor(() =>
    expect(
      socket.readyState === 3 ||
        socket.frames.some((frame) => frame.event === 'canvas_channel_snapshot')
    ).toBe(true)
  );
  return {
    stream: named[0],
    documents: socket.frames.some((frame) => frame.event === 'canvas_channel_snapshot'),
    closed: socket.readyState === 3,
  };
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-stream-socket-'));
  initConfigManager(dir);
  await initBoundary(dir);
  db = createDb(path.join(dir, 'dork.db'));
  runMigrations(db);
  initAuth(db, dir);
  initAgentIdentityService(db);
  const rooms = createRoomSubsystem({ db });
  setRoomService(rooms.service);
  const http = composeDocChannelHttp({
    db,
    documents: rooms.canvasDocuments,
    rooms: rooms.service,
    roomStore: rooms.store,
    roomRepos: new RoomRepoStore(db, dir),
    approvals: new ApprovalService(db),
    installationId: 'test-install',
  });
  // The document stream boot installs (`startup/steps/connector-events-approvals.ts`).
  const authority = {
    resolveScope: (scope: string) => rooms.canvasDocuments.lifecycle.resolveScope(scope),
    requireScopeCurrent: (scope: string, actor: DocChannelActor): undefined => {
      http.authorization.requireScopeCurrent(scope, actor);
      return undefined;
    },
    requireDocumentCurrent: (id: string, scope: string, actor: DocChannelActor): undefined => {
      if (http.authorization.requireCurrent(id, actor).scope !== scope)
        throw new Error('Document stream scope changed.');
      return undefined;
    },
  };
  const live = new DocChannelLiveBuffer(http.channels, authority);
  const scopes = new DocScopeStream(rooms.canvasDocuments, http.service, live, authority);
  setDocScopeNotificationsFactory((scope, caller) => (signal) => {
    try {
      const actor = http.actor(caller, 'read');
      named.push(actor.principal.claims.kind);
      return scopes.subscribe(scope, actor, signal);
    } catch (error) {
      named.push(String((error as { code?: unknown }).code));
      throw error;
    }
  });
  undoLookups = wireCallerLookups(db);
  // Login off: the gate admits this computer with no password, as a fresh install does.
  configManager.set('auth', { enabled: false });
  const auth = getAuth()!;
  expect((await auth.api.signUpEmail({ body: { ...OWNER, name: 'Owner' } })).user).toBeDefined();
  const owner = readOwnerAccount()!;
  const shared = await auth.api.createApiKey({ body: { userId: owner.id, name: 'shared' } });
  markLegacyMcpKey(db, shared.id);
  keys.legacy = shared.key;
  const author = rooms.authors.bindOwner(owner.id).id;
  roomId = rooms.service.createRoom(
    { kind: 'channel', title: 'Shared', members: [], agentPaths: [] },
    viewerOf(rooms.service, author)
  ).id;
  rooms.canvas.open(`room:${roomId}`, author, { type: 'url', url: 'https://example.test/s' });
}, 60_000);

afterAll(() => {
  for (const socket of sockets) socket.close();
  setDocScopeNotificationsFactory(undefined);
  undoLookups();
  configManager.set('auth', { enabled: false });
  resetAgentIdentityService();
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the document stream through a room socket', () => {
  it('opens for the person at this computer, as the owner', async () => {
    expect(await subscribe({})).toEqual({ stream: 'operator', documents: true, closed: false });
  });

  // Today the room's own door refuses both before the document stream subscribes, so the
  // stream never names them: neither is ever the owner there.
  it('refuses the legacy MCP key before the document stream subscribes', async () => {
    expect(await subscribe({ authorization: `Bearer ${keys.legacy}` })).toEqual({
      room: 401,
      message: CANNOT_USE_ROOMS,
    });
    expect(named).toEqual([]);
  });

  it('refuses an approval retry before the document stream subscribes', async () => {
    expect(await subscribe({ 'x-dorkos-approval': 'dork_approval_made-up' })).toEqual({
      room: 401,
      message: CANNOT_USE_ROOMS,
    });
    expect(named).toEqual([]);
  });
});
