/**
 * A room seat's chat at its own runtime and level, and every move that continues it in a new chat.
 * The production seat mover and the real writes of each move over a real database; only the
 * runtimes and the accounts are doubles. Importing it sets up and clears each test.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { sessionLimits, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../../lib/boundary.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { writeContinuationSettings } from '../../../services/core/runtime-seam/save-session-settings.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../../services/core/turn-power/chat-rise-facts.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { carryMovedChatMarks } from '../../../services/core/turn-power/seat-marks.js';
import { setTestAccountWorld } from '../../../services/rooms/reseat/test-account-world.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { carriedSettings } from '../../../services/session/fleet/carry-over-power.js';
import {
  ChatLinkStore,
  setChatLinkStore,
} from '../../../services/session/fleet/chat-link-store.js';
import {
  continueOnAccount,
  installRuntimeMove,
} from '../../../services/session/fleet/continue-on-runtime.js';
import { createRoomSeatMover } from '../room-seat-mover.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../services/rooms/reseat/required-launch-store.js';

const ROOM = 'room-1';
const AUTHOR = 'author-ana';
/** The chat every move starts from. */
export const OLD = 'old-chat';

/** This test's database. */
export let db: Db;
/** This test's agent folder. */
export let home: string;
/** The runtime the old chat ran on. */
export let claude: FakeAgentRuntime;
let store: RoomStore;
/** Takes back the usage-limit move, as its owner does when the chat never starts. */
export let discardLimitMove: () => boolean;

const seat = () => ({ roomId: ROOM, authorId: AUTHOR, agentPath: home, sessionId: OLD });
const seated = () => store.getRoomSession(ROOM, AUTHOR)!;

/** Each move that keeps the chat's runtime, and the chat it makes. */
export const MOVES: Record<string, () => Promise<string>> = {
  'a seat a person moves': async () => {
    setTestAccountWorld(
      { accounts: [{ id: 'spent', limited: true }, { id: 'fresh' }], startAccount: 'spent' },
      true
    );
    await createRoomSeatMover({ store, transcripts: undefined, activity: () => undefined }).byHand(
      seat(),
      { accountId: 'fresh', by: 'Casey', hideAccounts: false }
    );
    return seated();
  },
  'a seat whose chat expired': async () => {
    await createRoomSeatMover({
      store,
      transcripts: { agentPathFor: () => home, hasTranscript: async () => false },
      activity: () => undefined,
    }).beforeTurn(seat(), 'entry-1', { hideAccounts: false });
    return seated();
  },
  'a chat carried on when its account is out': () => continueOnAccount(OLD, 'out', null),
  'a chat continued from a usage limit': async () => {
    const source = {
      sessionId: OLD,
      since: '2026-12-01T09:00:00.000Z',
      accountId: 'spent',
      plan: '{"mode":"wait"}',
      claimedBy: null,
    };
    db.insert(sessionLimits)
      .values({
        ...source,
        window: 'five_hour',
        scope: 'account',
        state: 'limited',
        updatedAt: source.since,
      })
      .run();
    const settings = (await runtimeRegistry.getSessionSettings(OLD)) ?? {};
    await runtimeRegistry.saveSessionSettings('limit-chat', carriedSettings(settings, {}), {
      kind: 'limit-move-birth',
      sessionId: 'limit-chat',
      source,
      records: () => ({}),
      reserveStarter: (discard) => {
        discardLimitMove = discard;
        return undefined;
      },
    });
    return 'limit-chat';
  },
};

beforeEach(async () => {
  await initBoundary(realpathSync(tmpdir()));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'moved-chat-')));
  db = createTestDb();
  runtimeRegistry.setDb(db);
  for (const type of ['claude-code', 'codex']) {
    const runtime = new FakeAgentRuntime(type);
    runtime.getCapabilities.mockReturnValue({ ...CLAUDE_CODE_CAPABILITIES, type });
    runtime.getMessageHistory.mockResolvedValue([
      { id: 'm1', role: 'user', content: 'Ship the invoice page' },
    ]);
    runtimeRegistry.register(runtime);
    if (type === 'claude-code') claude = runtime;
  }
  runtimeRegistry.setDefault('claude-code');
  registerTestHomes([home]);
  setContinuationHoldDb(db);
  setChatRiseFacts(createChatRiseFacts(db));
  setChatLinkStore(new ChatLinkStore(db));
  installRuntimeMove({
    carryMarks: carryMovedChatMarks,
    registry: runtimeRegistry,
    writeSettings: writeContinuationSettings,
  });
  store = new RoomStore(db);
  const createdAt = new Date().toISOString();
  store.bindRoomSession(ROOM, AUTHOR, OLD, createdAt);
  db.insert(sessionMetadata)
    .values({
      sessionId: OLD,
      runtime: 'claude-code',
      agentPath: home,
      launchOrigin: 'room',
      modelLaunchState: 'established-v1',
      permissionMode: 'default',
      createdAt,
    })
    .run();
});

afterEach(() => {
  setTestAccountWorld(null, true);
  installRuntimeMove(undefined);
  setChatLinkStore(undefined);
  setChatRiseFacts(null);
  setContinuationHoldDb(undefined);
  clearTestHomes();
  rmSync(home, { recursive: true, force: true });
});
