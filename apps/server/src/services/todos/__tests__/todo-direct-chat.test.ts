/**
 * To-do turns in the Direct chat (DOR-3088, Security's Option A and Musts 1-4): where a turn runs,
 * the card, and the ceiling every turn names.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { roomEntries, type Db } from '@dorkos/db';

const { postTodoCard } = vi.hoisted(() => ({ postTodoCard: vi.fn() }));
vi.mock('../../rooms/index.js', () => ({ getRoomService: () => ({ postTodoCard }) }));
vi.mock('../../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { todoRunsInDirectChat } from '../todo-turn-power.js';
import { todoTurnSeams } from '../todo-turn-wiring.js';
import {
  TODO_CARD_TEXT,
  todoDirectChatPort,
  type TodoDirectChatPort,
} from '../todo-direct-chat.js';
import type { TodoTurnLaunch } from '../todo-turns.js';
import { setComputerReads } from '../../core/computer-reads/computer-reads.js';
import type { LaunchFacts } from '@dorkos/shared/turn-launch-facts';
import { clampModeToCeiling } from '@dorkos/shared/permission-semantics';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import {
  CODEX_APP_SERVER_PERMISSION_MODES,
  CODEX_CAPABILITIES,
} from '../../runtimes/codex/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../runtimes/opencode/runtime-constants.js';

const CHAT = { roomId: 'room-dm', sessionId: 'session-dm', agentAuthorId: 'author-a' };

function launchOf(overrides: Partial<TodoTurnLaunch> = {}): TodoTurnLaunch {
  return {
    todoId: 'todo-1',
    agentId: 'agent-a',
    content: 'Do it',
    permissionCeiling: undefined,
    carriedMarks: undefined,
    inDirectChat: true,
    cardForPerson: true,
    ...overrides,
  };
}

/** A stored row's fields the rule reads, the person's own unmarked to-do unless overridden. */
function row(fields: Partial<Parameters<typeof todoRunsInDirectChat>[0]> = {}) {
  return {
    authority: 'person',
    authorityMarks: '{}',
    sourceRoomEntryId: null,
    folder: null,
    brief: null,
    ...fields,
  };
}

describe('todoRunsInDirectChat', () => {
  it("is the person's own to-do with no mark, and nothing else", () => {
    expect(todoRunsInDirectChat(row())).toBe(true);
    expect(todoRunsInDirectChat(row({ authorityMarks: '{"outsider":true}' }))).toBe(false);
    expect(
      todoRunsInDirectChat(
        row({ authorityMarks: '{"teammate":[{"roomId":"r1","authorId":"m1"}]}' })
      )
    ).toBe(false);
    expect(todoRunsInDirectChat(row({ authority: 'runtime-default' }))).toBe(false);
    expect(todoRunsInDirectChat(row({ authority: '{"asks":"never","reach":"everything"}' }))).toBe(
      false
    );
  });

  it("keeps a to-do made from a message out of it, even the person's own", () => {
    expect(todoRunsInDirectChat(row({ sourceRoomEntryId: 'e1' }))).toBe(false);
  });

  it('keeps a moved queue item in a chat of its own, as the queue gave it (DOR-5704)', () => {
    expect(todoRunsInDirectChat(row({ folder: '/work/plan' }))).toBe(false);
    expect(todoRunsInDirectChat(row({ brief: 'The whole prompt.' }))).toBe(false);
  });
});

describe('the to-do launcher', () => {
  let db: Db;
  let port: {
    chatFor: ReturnType<typeof vi.fn<TodoDirectChatPort['chatFor']>>;
    seatFor: TodoDirectChatPort['seatFor'];
    postCardOnce: ReturnType<typeof vi.fn<TodoDirectChatPort['postCardOnce']>>;
    agentLevel: ReturnType<typeof vi.fn<TodoDirectChatPort['agentLevel']>>;
  };

  function seams() {
    return todoTurnSeams({
      db,
      meshCore: () => ({
        get: () => ({ id: 'agent-a', name: 'DorkBot', runtime: 'claude-code' }) as never,
        getProjectPath: () => '/agents/dorkbot',
      }),
      directChats: port,
      wake: () => true,
    });
  }

  beforeEach(() => {
    db = createTestDb();
    port = {
      chatFor: vi.fn<TodoDirectChatPort['chatFor']>(() => CHAT),
      seatFor: async ({ sessionId }) => ({
        stillHolds: () => true,
        take: () => sessionId,
        taken: () => undefined,
      }),
      postCardOnce: vi.fn<TodoDirectChatPort['postCardOnce']>(),
      agentLevel: vi.fn<TodoDirectChatPort['agentLevel']>(
        async () => ({ asks: 'when-risky', reach: 'workspace' }) as never
      ),
    };
  });

  it('runs a moved item in its folder only once its own start would allow it (DOR-5704)', async () => {
    const folder = '/work/plan';
    const asked: [string, string][] = [];
    const checked = (refusal: string | undefined) =>
      todoTurnSeams({
        db,
        meshCore: () => ({
          get: () => ({ id: 'agent-a', name: 'DorkBot', runtime: 'claude-code' }) as never,
          getProjectPath: () => '/agents/dorkbot',
        }),
        directChats: port,
        wake: () => true,
        folderRefusal: async (agentPath, path) => {
          asked.push([agentPath, path]);
          // The check answers the resolved path, and that is where the turn runs.
          return refusal ? { refused: refusal } : { cwd: '/resolved/plan' };
        },
      });
    const launch = launchOf({ folder, inDirectChat: false, cardForPerson: false });
    await expect(checked('outside the boundary').prepare(launch)).rejects.toThrow(/boundary/);
    // With nothing to check it against, a folder is never used.
    await expect(seams().prepare(launch)).rejects.toThrow(/folder/);
    await expect(checked(undefined).prepare(launch)).resolves.toMatchObject({
      cwd: '/resolved/plan',
    });
    expect(asked).toEqual([
      ['/agents/dorkbot', folder],
      ['/agents/dorkbot', folder],
    ]);
  });

  it("runs the person's own to-do in the Direct chat's session, at the agent's set level", async () => {
    const start = await seams().prepare(launchOf());
    expect(port.postCardOnce).toHaveBeenCalledWith('room-dm', 'todo-1');
    expect(start).toMatchObject({
      sessionId: 'session-dm',
      agentId: 'agent-a',
      runtime: 'claude-code',
      unattended: true,
      // G1 / Must 4: named, so the chat's own mode can only hold it lower.
      permissionCeiling: { asks: 'when-risky', reach: 'workspace' },
    });
  });

  it('runs any other to-do in a chat of its own at its stored bound, with the card still posted', async () => {
    const start = await seams().prepare(
      launchOf({
        inDirectChat: false,
        permissionCeiling: 'runtime-default',
        carriedMarks: { outsider: true },
      })
    );
    expect(start.sessionId).not.toBe('session-dm');
    expect(port.postCardOnce).toHaveBeenCalledWith('room-dm', 'todo-1');
    expect(port.agentLevel).not.toHaveBeenCalled();
    expect(start).toMatchObject({
      permissionCeiling: 'runtime-default',
      carriedMarks: { outsider: true },
    });
  });

  it('holds a turn whose agent level cannot be read to the stranger bound (Must 4)', async () => {
    port.agentLevel.mockResolvedValue('runtime-default');
    const start = await seams().prepare(launchOf());
    expect(start.permissionCeiling).toBe('runtime-default');
  });

  it('still starts the turn, in a chat of its own, when no Direct chat can be made', async () => {
    port.chatFor.mockImplementation(() => {
      throw new Error('rooms are not up');
    });
    const start = await seams().prepare(launchOf());
    expect(start.sessionId).not.toBe('session-dm');
  });

  it('makes no chat and no card for a to-do one agent gives another', async () => {
    const start = await seams().prepare(
      launchOf({ inDirectChat: false, cardForPerson: false, permissionCeiling: 'runtime-default' })
    );
    expect(port.chatFor).not.toHaveBeenCalled();
    expect(port.postCardOnce).not.toHaveBeenCalled();
    expect(start.sessionId).not.toBe('session-dm');
  });

  it("still runs the person's own to-do in their Direct chat when its card fails", async () => {
    port.postCardOnce.mockImplementation(() => {
      throw new Error('the room is archived');
    });
    const start = await seams().prepare(launchOf());
    expect(start.sessionId).toBe('session-dm');
  });

  it("posts the card with a fixed line, never the to-do's words (G3)", () => {
    postTodoCard.mockReset();
    todoDirectChatPort(db).postCardOnce('room-dm', 'todo-1');
    expect(postTodoCard).toHaveBeenCalledWith('room-dm', {
      text: TODO_CARD_TEXT,
      todoId: 'todo-1',
    });
    expect(db.select().from(roomEntries).all()).toEqual([]);
  });
});

describe("an agent's level for its to-do turn (spec send-to-an-agent §12.4)", () => {
  const ACT = { asks: 'when-risky', reach: 'edit' } as const;
  /** The agent's level as the port reads it, with this computer answering `facts`. */
  async function levelWith(facts: Pick<LaunchFacts, 'stop' | 'level'>) {
    setComputerReads(() => ({
      launchFacts: async () => ({
        runtime: 'claude-code',
        runtimeKnown: true,
        runtimesReady: true,
        ...facts,
      }),
    }));
    try {
      return await todoDirectChatPort(createTestDb()).agentLevel('/agents/a', 'claude-code');
    } finally {
      setComputerReads(undefined);
    }
  }

  it('holds an agent with no stop of its own to Ask first under a looser runtime default', async () => {
    expect(await levelWith({ stop: null, level: ACT })).toEqual({ asks: 'always', reach: 'edit' });
  });

  // Claude Code runs in Default, never Plan: the to-do works and asks before each change.
  it.each([
    ['Claude Code', CLAUDE_CODE_CAPABILITIES.permissionModes],
    ['Codex', CODEX_CAPABILITIES.permissionModes],
    ['Codex app server', CODEX_APP_SERVER_PERMISSION_MODES],
    ['OpenCode', OPENCODE_CAPABILITIES.permissionModes],
  ])('%s: with no stop, the turn runs in its own default mode and no looser', async (_n, modes) => {
    const { asks, reach } = modes.values.find((m) => m.id === modes.default)!;
    const bound = await levelWith({ stop: null, level: { asks, reach } });
    expect(clampModeToCeiling(modes, 'default', bound)).toBe('default');
    expect(clampModeToCeiling(modes, 'acceptEdits', bound)).toBe('default');
    expect(clampModeToCeiling(modes, 'bypassPermissions', bound)).toBe('default');
  });

  it('holds a turn with no level to read to the runtime default', async () => {
    expect(await levelWith({ stop: null })).toBe('runtime-default');
  });

  it('keeps an agent with a stop of its own at exactly that level', async () => {
    expect(await levelWith({ stop: 'act', level: ACT })).toEqual(ACT);
  });
});
