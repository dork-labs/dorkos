/**
 * The Linear allowance switched on (DOR-5645): boot wires who started a turn's chain
 * (`liveChainOriginOf`), so a teammate's chain skips the card and a stranger's still asks. Also
 * Security's conditions on switching it on: a seat this process did not see born is never `team`
 * (1), a let-through line names the chain's origin and the marks' sources (2), and a marked turn
 * passes only when every mark is a read of the same Linear connection (3). The harness is
 * `allowance-harness.ts`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { markRunningTurnOutsider } from '../../../core/turn-power/turn-levels.js';
import { readSourcesOf } from '../../../core/turn-power/live-outsider-turns.js';
import { noteOwnersCleanSend } from '../../../core/turn-power/held-chat-mark.js';
import {
  liveChainOriginOf,
  noteRoomChainOrigin,
  resetChainOrigins,
} from '../../../core/turn-power/turn-start-marks.js';
import {
  AGENT,
  ISSUE_IN_TEAM,
  REV,
  TEAM,
  TRACKER,
  useAllowanceHarness,
} from './allowance-harness.js';

const CREATE = { team_id: TEAM, title: 'Water the garden' };

let counter = 0;
const fresh = (name: string) => `switch-on-${name}-${(counter += 1)}`;

describe('the allowance switched on at boot (DOR-5645)', () => {
  const h = useAllowanceHarness({ realOrigins: true });

  /**
   * A room turn on a seat chat, with what the room worked out about the chain; `firstTurn` as the
   * room launch sets it when the chat had no row yet.
   */
  const roomTurn = (chat: string, origin: 'team' | 'stranger', firstTurn = false) => {
    const turnId = fresh('turn');
    noteRoomChainOrigin(turnId, origin);
    const marker = { roomId: 'room-garden', authorId: 'wren', turnId };
    return {
      chat,
      opts: { roomTurn: firstTurn ? { ...marker, firstTurn: true as const } : marker },
    };
  };

  it('runs a Linear write from a teammate-only room with no card', async () => {
    const chat = await h.markedChat(undefined, undefined, roomTurn(fresh('seat'), 'team', true));
    expect(liveChainOriginOf(chat)).toBe('team');
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
  });

  it("runs a Linear write in the owner's own chat with no card", async () => {
    const chat = fresh('direct');
    const messageId = fresh('msg');
    noteOwnersCleanSend(messageId, chat);
    await h.markedChat(undefined, undefined, { chat, opts: { messageId } });
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
  });

  it("cards a Linear write in a stranger's chain, and writes nothing", async () => {
    const chat = await h.markedChat(
      undefined,
      undefined,
      roomTurn(fresh('seat'), 'stranger', true)
    );
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
    expect(h.wrote()).toEqual([]);
  });

  it('cards a turn nobody vouched for', async () => {
    const chat = await h.markedChat();
    expect(liveChainOriginOf(chat)).toBe('unknown');
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
  });

  // Security's condition 1.
  it('cards a teammate room turn on a seat older than this process', async () => {
    const chat = await h.markedChat(undefined, undefined, roomTurn(fresh('old-seat'), 'team'));
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
  });

  it('cards an owner-only room turn on a stranger seat after a restart', async () => {
    const seat = fresh('seat');
    await h.markedChat(undefined, undefined, roomTurn(seat, 'stranger', true));
    resetChainOrigins();
    const chat = await h.markedChat(undefined, undefined, roomTurn(seat, 'team'));
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
  });
});

describe('what a teammate chain may have read (Security, condition 3)', () => {
  const h = useAllowanceHarness();

  it('runs when the only read was the same Linear connection', async () => {
    const chat = await h.markedChat();
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
  });

  it('cards when the agent also read a web page', async () => {
    const chat = await h.markedChat();
    markRunningTurnOutsider(chat, AGENT.agentPath, { kind: 'web', tool: 'WebFetch' });
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
  });

  it('cards a write to one Linear account after a read of another, and the team read adds no source', async () => {
    const other = { kind: 'connector', connectionId: 'connection-second-linear' } as const;
    const chat = await h.markedChat('team', other);
    expect((await h.write(chat, REV.update, { issueId: ISSUE_IN_TEAM })).cards).toBe(1);
    expect(readSourcesOf(chat)).toMatchObject([other]);
  });

  it('cards a turn that started with a carried mark, though it then read only Linear', async () => {
    const chat = await h.markedChat('team', undefined, {
      opts: { carriedMarks: { outsider: true } },
    });
    expect((await h.write(chat, REV.create, CREATE)).cards).toBe(1);
  });

  // DOR-5646: the write's own answer is that connection's text; the operations list is DorkOS's own
  // and adds no source (fewer-asks §6).
  it('runs the operations list and two writes to the same Linear connection with no card', async () => {
    const chat = await h.markedChat();
    await h.listOperations(chat, TRACKER);
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
    expect(readSourcesOf(chat)).toMatchObject([{ kind: 'connector', connectionId: TRACKER }]);
  });

  it('adds no source for an operations list that failed, so the write still runs', async () => {
    const chat = await h.markedChat();
    await h.listOperations(chat, 'connection-not-given').catch(() => undefined);
    expect(readSourcesOf(chat)).toEqual([{ kind: 'connector', connectionId: TRACKER }]);
    expect(await h.write(chat, REV.create, CREATE)).toEqual({ outcome: 'ran', cards: 0 });
  });

  it("marks a turn with the written connection's own source, even from an unmarked start", async () => {
    const chat = await h.markedChat('team', null);
    expect((await h.write(chat, REV.create, CREATE)).outcome).toBe('ran');
    expect(readSourcesOf(chat)).toMatchObject([{ kind: 'connector', connectionId: TRACKER }]);
  });

  it('keeps the generic mark on an archive', async () => {
    const chat = await h.markedChat('team', null);
    expect((await h.destroy(chat, REV.archive, { issue_id: ISSUE_IN_TEAM })).outcome).toBe('ran');
    expect(readSourcesOf(chat)).toMatchObject([{ kind: 'dorkos-tool' }]);
  });

  it('leaves an unmarked turn unmarked after an operations list answered for another connection', async () => {
    const chat = await h.markedChat('team', null);
    await h.listOperations(chat, 'connection-alias');
    expect(readSourcesOf(chat)).toEqual([]);
  });

  // Security's condition 2.
  it("names the chain's origin and the marks' sources on the line of a write it lets through", async () => {
    const chat = await h.markedChat();
    await h.write(chat, REV.create, CREATE);
    const line = h.lines.find((one) => one.eventType === 'agent.allowance_write');
    expect(line?.metadata).toMatchObject({
      chainOrigin: 'team',
      markSources: [`connector:${TRACKER}`],
    });
  });
});
