/**
 * A mark that lands on the space side reaches the rules object the turn's gates read, whoever placed
 * it (C23b part 3, Security's ruling A), wired as boot wires it. It only rises, a renewal keeps it,
 * the object held for background work takes it too, and one that lands after the object was let go is
 * on the chat's next turn. A store that cannot be read refuses the send.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TurnRules } from '@dorkos/shared/turn-rules';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  holdTestTurnRules,
  testRunOpts,
  withTestRunIds,
} from '../../../__tests__/setup/turn-rules-wiring.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { markAfterDorkosTool } from '../../../services/core/capabilities/dorkos-tool-reads.js';
import { markCallerTurnWithSources } from '../../../services/core/capabilities/mark-caller-turn.js';
import { attachTurnRules } from '../../../services/core/runtime-seam/attach-turn-rules.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  chatReadSources,
  setSwitchReadDrafts,
} from '../../../services/core/turn-power/chat-outside-words.js';
import { noteOwnersCleanSend } from '../../../services/core/turn-power/held-chat-mark.js';
import {
  noteReadMark,
  resetLiveOutsiderTurns,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import {
  noteSwitchRead,
  setSwitchReadsDb,
} from '../../../services/core/turn-power/mark-record/switch-reads.js';
import {
  noteRoomTurnWords,
  setOutsideWordsDb,
} from '../../../services/core/turn-power/outside-words.js';
import { resetRunningTurnMarks } from '../../../services/core/turn-power/running-turn-marks.js';
import {
  aliasTurnLevel,
  markRunningTurn,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../../services/core/turn-power/turn-levels.js';
import { TURN_RULES_LEASE_MS } from '../../../services/core/turn-power/turn-rules/builder.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { chatIsMarkedNow } from '../../../services/runtimes/shared/policy/turn-marks-held.js';
import {
  resetTurnRules,
  turnRulesOf,
} from '../../../services/session/turn-port/turn-rules/holder.js';

const WREN = '/agents/wren';
const PAT = [{ roomId: 'room-a', authorId: 'pat-example' }];

beforeEach(() => registerTestHomes([WREN]));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setSwitchReadDrafts(undefined);
  setSwitchReadsDb(undefined);
  setOutsideWordsDb(undefined);
  resetTurnRules();
  resetRunningTurnMarks();
  resetLiveOutsiderTurns();
  clearTestHomes();
});

/** One turn of `chat` with its object held; `now` reads what its gates read. */
function held(chat: string = randomUUID(), cwd = WREN) {
  const runId = testRunOpts().runId!;
  const hold = holdTestTurnRules({ sessionId: chat, runId, cwd });
  return { chat, runId, hold, now: () => turnRulesOf(chat, runId) };
}

/** Send the owner's own turns of one chat through the seam as the registry layers it; the object each started with. */
function sender(chat: string) {
  const started: (TurnRules | undefined)[] = [];
  const bare = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(id: string, _text: string, opts?: MessageOpts): AsyncGenerator<StreamEvent> {
      started.push(turnRulesOf(id, opts!.runId!));
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  const runtime = withTestRunIds(
    recordTurnLevels(attachTurnRules(bare), () => 'bypassPermissions')
  );
  return async () => {
    // The owner's own clean send, which is the one that ends what the last turn read.
    const messageId = randomUUID();
    noteOwnersCleanSend(messageId, chat);
    for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: WREN, messageId })) {
      // drain
    }
    return started.at(-1);
  };
}

describe('a mark that lands while a turn runs', () => {
  it.each<[string, (chat: string) => void]>([
    [
      'a relay message read (from an A2A agent or a chat app)',
      (sessionId) =>
        markAfterDorkosTool('relay.list_exchanges', { sessionId, identity: { agentPath: WREN } }),
    ],
    [
      'a mini app tool’s answer',
      (sessionId) =>
        markAfterDorkosTool('ext_inbox__list_mail', { sessionId, identity: { agentPath: WREN } }),
    ],
    [
      'another agent’s chat, which read outside text',
      (sessionId) => {
        const theirs = randomUUID();
        markRunningTurnOutsider(theirs, undefined, {
          kind: 'web',
          tool: 'WebFetch',
          host: 'example.com',
        });
        const sources = chatReadSources(theirs);
        expect(sources).not.toEqual([]);
        markCallerTurnWithSources(
          { sessionId, identity: { agentPath: WREN } },
          sources,
          'chat.read'
        );
      },
    ],
    [
      'an agent computer’s DorkOS tool call',
      (chat) => noteReadMark(chat, WREN, { kind: 'unknown' }),
    ],
  ])('%s raises the object the turn holds', (_what, land) => {
    const turn = held();
    const before = turn.now()!;
    expect(before.marks.outsider).toBe(false);
    land(turn.chat);
    const after = turn.now()!;
    expect(after.marks.outsider).toBe(true);
    expect(after.outsideText.chatRead).toBe(true);
    expect(after.version).toBe(before.version + 1);
    expect(after.level).toEqual(before.level);
  });

  it('carries a teammate’s words, a room turn’s note and a read the switch let through', () => {
    const turn = held();
    markRunningTurn(turn.chat, { teammate: PAT });
    expect(turn.now()).toMatchObject({ tier: 'teammate', version: 2, marks: { teammate: PAT } });
    noteRoomTurnWords(turn.chat, true);
    expect(turn.now()!.outsideText).toMatchObject({ note: true, chatRead: true });
    noteSwitchRead(turn.chat, WREN, 'off');
    expect(turn.now()!.outsideText.letThrough).toBe(true);
    expect(turn.now()!.marks).toEqual({ outsider: false, teammate: PAT });
  });

  it('counts a read the switch let through in another chat of the same agent only', () => {
    const [wrens, someoneElses] = [held(), held(randomUUID(), '/agents/nobody')];
    noteSwitchRead(randomUUID(), WREN, 'off');
    expect(wrens.now()!.outsideText.letThrough).toBe(true);
    expect(someoneElses.now()!.outsideText.letThrough).toBe(false);
  });

  it('is still there after renewals, and nothing takes it away', () => {
    vi.useFakeTimers();
    const turn = held();
    const built = turn.now()!;
    noteRoomTurnWords(turn.chat, true);
    markRunningTurnOutsider(turn.chat, WREN);
    const raised = turn.now()!;
    vi.advanceTimersByTime(TURN_RULES_LEASE_MS);
    noteRoomTurnWords(turn.chat, false);
    markRunningTurn(turn.chat, { teammate: PAT });
    const renewed = turn.now()!;
    expect(renewed.notAfter).toBeGreaterThan(built.notAfter);
    expect(renewed.marks.outsider).toBe(true);
    expect(renewed.outsideText.note).toBe(true);
    expect(renewed.version).toBeGreaterThan(raised.version);
    expect(Object.isFrozen(renewed.marks)).toBe(true);
  });

  it('follows a chat its runtime renamed', () => {
    const turn = held();
    const renamed = randomUUID();
    aliasTurnLevel(turn.chat, renamed);
    markRunningTurnOutsider(renamed, WREN);
    noteSwitchRead(renamed, undefined, 'off');
    noteRoomTurnWords(renamed, true);
    expect(turn.now()!.marks.outsider).toBe(true);
    expect(turn.now()!.outsideText).toEqual({ note: true, letThrough: true, chatRead: true });
  });
});

describe('a mark that lands once the stream is over', () => {
  it('goes into the object the run’s background work still holds', () => {
    const turn = held();
    turn.hold.ended(() => true);
    markRunningTurnOutsider(turn.chat, WREN);
    expect(turn.now()!.marks.outsider).toBe(true);
  });

  it.each<[string, (chat: string) => void, object]>([
    ['outside text', (chat) => markRunningTurnOutsider(chat, WREN), { marks: { outsider: true } }],
    [
      'a teammate’s words',
      (chat) => markRunningTurn(chat, { teammate: PAT }),
      {
        marks: { teammate: PAT },
        tier: 'teammate',
      },
    ],
    [
      'a read the switch let through',
      (chat) => noteSwitchRead(chat, WREN, 'off'),
      {
        outsideText: { letThrough: true },
      },
    ],
  ])('starts the chat’s next turn with %s when nothing holds one', async (_what, land, has) => {
    const chat = randomUUID();
    const send = sender(chat);
    expect(await send()).toMatchObject({
      marks: { outsider: false, teammate: [] },
      outsideText: { letThrough: false },
    });
    land(chat);
    expect(await send()).toMatchObject(has);
  });
});

describe('a send whose marks cannot be read', () => {
  it.each<[string, () => void]>([
    [
      'the outside-words note',
      () => {
        const db = createTestDb();
        setOutsideWordsDb(db);
        db.$client.exec('DROP TABLE session_outside_words');
      },
    ],
    [
      'the let-through reads',
      () => {
        const db = createTestDb();
        setSwitchReadsDb(db);
        db.$client.exec('DROP TABLE session_switch_reads');
      },
    ],
    [
      'the handed-off draft',
      () =>
        setSwitchReadDrafts(() => {
          throw new Error('disk I/O error');
        }),
    ],
    [
      'the chat’s launch',
      () => {
        setOutsideWordsDb(createTestDb());
        vi.spyOn(runtimeRegistry, 'getSessionLaunchOrigin').mockImplementation(() => {
          throw new Error('disk I/O error');
        });
      },
    ],
  ])('is refused for %s', async (_what, breakIt) => {
    breakIt();
    await expect(sender(randomUUID())()).rejects.toMatchObject({ code: 'turn_rules_refused' });
  });

  it('is marked instead when the turn already runs', () => {
    const turn = held();
    setSwitchReadDrafts(() => {
      throw new Error('disk I/O error');
    });
    markRunningTurn(turn.chat, { teammate: PAT });
    expect(turn.now()!.outsideText.letThrough).toBe(true);
  });
});

describe('words staged for a chat between turns', () => {
  it('ask the space when no turn of the chat has run in this process', async () => {
    // Red when: a chat the holder has no history of passes for clean, so a stranger's chat is too.
    const chat = randomUUID();
    await sender(chat)();
    markRunningTurnOutsider(chat);
    resetTurnRules();
    expect(chatIsMarkedNow(chat)).toBe(true);
    expect(chatIsMarkedNow(randomUUID())).toBe(false);
  });
});
