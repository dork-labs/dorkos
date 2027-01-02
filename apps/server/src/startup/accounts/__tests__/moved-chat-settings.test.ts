/**
 * A chat that moves to a new chat keeps its own settings: the level a person chose for it, and, when
 * nobody chose one, its agent's. Driven through the production seat mover and the real settings
 * writes of each move over a real database; only the runtimes and the accounts are doubles.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionLimits, sessionMetadata, type Db } from '@dorkos/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../../lib/boundary.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  runPersonModeUpdate,
  writeContinuationSettings,
} from '../../../services/core/runtime-seam/save-session-settings.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { boundTurnOpts } from '../../../services/core/turn-power/agent-level-bound.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../../services/core/turn-power/chat-rise-facts.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { carryMovedChatMarks } from '../../../services/core/turn-power/seat-marks.js';
import { setTestAccountWorld } from '../../../services/rooms/reseat/test-account-world.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { turnPermissionMode } from '../../../services/runtimes/claude-code/turn-permission.js';
import { carriedSettings } from '../../../services/session/fleet/carry-over-power.js';
import {
  ChatLinkStore,
  setChatLinkStore,
} from '../../../services/session/fleet/chat-link-store.js';
import {
  continueOnAccount,
  continueOnRuntime,
  installRuntimeMove,
} from '../../../services/session/fleet/continue-on-runtime.js';
import { createRoomSeatMover } from '../room-seat-mover.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../services/rooms/reseat/required-launch-store.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;
const ROOM = 'room-1';
const AUTHOR = 'author-ana';
const OLD = 'old-chat';

let db: Db;
let home: string;
let store: RoomStore;
/** The runtime the old chat ran on. */
let claude: FakeAgentRuntime;

const seat = () => ({ roomId: ROOM, authorId: AUTHOR, agentPath: home, sessionId: OLD });
const seated = () => store.getRoomSession(ROOM, AUTHOR)!;
const rowOf = (id: string) =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();

/** A person sets the chat's level, as the session route does. */
async function personSets(mode: string): Promise<void> {
  await runPersonModeUpdate(
    OLD,
    mode,
    async () => {
      await runtimeRegistry.saveSessionSettings(OLD, { permissionMode: mode });
      return { updated: true, permissionModePendingUntilNextTurn: false };
    },
    () => undefined
  );
}

/** The mode a chat's next turn starts at, under an agent at Full autonomy. */
async function nextTurnMode(id: string, runtime = 'claude-code'): Promise<string> {
  const sent: MessageOpts | undefined = await boundTurnOpts(
    runtimeRegistry.get(runtime),
    id,
    { cwd: home, forAgent: home },
    {
      storedModeOf: (chat) => runtimeRegistry.storedPermissionModeOf(chat),
      levelOf: async () => ({ stop: 'autonomy', mode: 'bypassPermissions' }),
      readsOutsideText: async () => false,
    }
  );
  return turnPermissionMode({
    permissionMode: runtimeRegistry.storedPermissionModeOf(id) ?? MODES.default!,
    ...(sent?.levelPermissionMode !== undefined ? { turnLevelMode: sent.levelPermissionMode } : {}),
    ...(sent?.permissionCeiling !== undefined
      ? { turnPermissionCeiling: sent.permissionCeiling }
      : {}),
  });
}

/** Each move, and the chat it makes. */
const MOVES: Record<string, () => Promise<string>> = {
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
      reserveStarter: () => undefined,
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

describe.each(Object.entries(MOVES))('%s', (_name, move) => {
  it.each(['default', 'acceptEdits'])('keeps the level a person chose: %s', async (mode) => {
    await personSets(mode);
    const moved = await move();
    expect(moved).not.toBe(OLD);
    expect(rowOf(moved)?.permissionMode).toBe(mode);
    expect(await nextTurnMode(moved)).toBe(mode);
  });

  it('still follows its agent’s level when nobody chose one', async () => {
    const moved = await move();
    expect(moved).not.toBe(OLD);
    expect(rowOf(moved)?.permissionMode).toBe('default');
    expect(await nextTurnMode(moved)).toBe('bypassPermissions');
  });
});

it('a chat continued on another runtime keeps the level a person chose', async () => {
  await personSets('default');
  const { sessionId } = await continueOnRuntime(OLD, 'codex', 'user-ana');
  expect(await nextTurnMode(sessionId, 'codex')).toBe('default');
});

it.each(['a seat a person moves', 'a chat carried on when its account is out'])(
  '%s: a level picked while the summary is written goes along',
  async (name) => {
    claude.getMessageHistory.mockImplementation(async () => {
      await personSets('acceptEdits');
      return [{ id: 'm1', role: 'user', content: 'Ship the invoice page' }];
    });
    expect(await nextTurnMode(await MOVES[name]!())).toBe('acceptEdits');
  }
);

it('a chat a person set to Full autonomy follows its agent’s level on another runtime', async () => {
  await personSets('bypassPermissions');
  const { sessionId } = await continueOnRuntime(OLD, 'codex', 'user-ana');
  expect(rowOf(sessionId)?.permissionMode).toBe('acceptEdits');
  expect(await nextTurnMode(sessionId, 'codex')).toBe('bypassPermissions');
});
