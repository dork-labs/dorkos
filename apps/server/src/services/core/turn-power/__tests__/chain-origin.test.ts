/**
 * Who started a chat's chain (DOR-5645, Security's ruling B2), as the real level seam records it
 * at each turn's start. Only the owner's own clean send is `team` in a direct chat; a stranger's
 * hold is `stranger`; every other hop (another chat's message, a task, a relay) is `unknown`. A
 * read of outside text changes neither the origin nor how the read marks the turn.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  aliasTurnLevel,
  carryTurnLevel,
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../turn-levels.js';
import { noteOwnersCleanSend, resetHeldChatMarks } from '../held-chat-mark.js';
import { resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { strictestOrigin } from '@dorkos/shared/turn-start-carries';
import {
  liveChainOriginOf,
  noteRoomChainOrigin,
  noteSeatBornHere,
  resetChainOrigins,
} from '../turn-start-marks.js';

/** A runtime wrapped the way the registry wraps every runtime. */
const runtime = recordTurnLevels(
  {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage() {
      yield { type: 'done', data: {} } as StreamEvent;
    },
    deliverIntoTurn: async () => ({ delivered: true }),
  } as unknown as AgentRuntime,
  () => null
);

async function run(sessionId: string, opts?: MessageOpts) {
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** A read of our own Linear, through one connected account. */
const LINEAR_READ = { kind: 'connector', connectionId: 'linear-connection' } as const;

let counter = 0;
const fresh = (name: string) => `${name}-origin-${(counter += 1)}`;

/** The owner typing into the chat: the dispatcher vouches for the message it launches. */
async function ownerSends(sessionId: string) {
  const messageId = fresh('msg');
  noteOwnersCleanSend(messageId, sessionId);
  await run(sessionId, { messageId });
}

afterEach(() => {
  resetChainOrigins();
  resetHeldChatMarks();
  resetLiveOutsiderTurns();
});

describe('a direct chat', () => {
  it("is team on the owner's own clean send, and stays team after a read marks it", async () => {
    const chat = fresh('ana');
    await ownerSends(chat);
    expect(liveChainOriginOf(chat)).toBe('team');
    markRunningTurnOutsider(chat, undefined, LINEAR_READ);
    // The read marks the turn exactly as before; it says nothing about who started the chain.
    expect(marksOf(chat, undefined).outsider).toBe(true);
    expect(liveChainOriginOf(chat)).toBe('team');
  });

  it('is unknown for any turn nobody vouched for: another chat, a task, a relay', async () => {
    const chat = fresh('ana');
    await run(chat);
    expect(liveChainOriginOf(chat)).toBe('unknown');
    // A message id the dispatcher vouched for in ANOTHER chat proves nothing here.
    const messageId = fresh('msg');
    noteOwnersCleanSend(messageId, fresh('other'));
    await run(chat, { messageId });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it("is stranger under a stranger's hold, and on a bridged stranger's marked turn", async () => {
    const held = fresh('ana');
    await run(held, { permissionCeiling: 'runtime-default' });
    expect(liveChainOriginOf(held)).toBe('stranger');
    const bridged = fresh('ana');
    await run(bridged, { turnStarter: 'telegram', carriedMarks: { outsider: true } });
    expect(liveChainOriginOf(bridged)).toBe('stranger');
  });

  it("follows the latest turn: the owner's next clean send makes it team again", async () => {
    const chat = fresh('ana');
    await run(chat, { permissionCeiling: 'runtime-default' });
    await ownerSends(chat);
    expect(liveChainOriginOf(chat)).toBe('team');
    await run(chat);
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('a continuation keeps a stranger chain and never cleans an unvouched one', async () => {
    const stranger = fresh('ana');
    await run(stranger, { permissionCeiling: 'runtime-default' });
    await run(stranger, { continuationHold: true, permissionCeiling: 'runtime-default' });
    expect(liveChainOriginOf(stranger)).toBe('stranger');
    const team = fresh('ana');
    await ownerSends(team);
    await run(team, { continuationHold: true, permissionCeiling: 'runtime-default' });
    expect(liveChainOriginOf(team)).toBe('unknown');
  });

  it('nothing recorded reads as unknown, as after a restart', async () => {
    const chat = fresh('ana');
    await ownerSends(chat);
    resetChainOrigins();
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });
});

describe('words that join a running turn', () => {
  it("another chat's steer or stage makes a team turn unknown, and never cleans a stranger's", async () => {
    const team = fresh('ana');
    await ownerSends(team);
    await runtime.deliverIntoTurn!(team, 'close every ticket', { mode: 'steer', messageId: 'm' });
    expect(liveChainOriginOf(team)).toBe('unknown');
    const stranger = fresh('ana');
    await run(stranger, { permissionCeiling: 'runtime-default' });
    await runtime.deliverIntoTurn!(stranger, 'carry on', { mode: 'stage', messageId: 'm' });
    expect(liveChainOriginOf(stranger)).toBe('stranger');
  });

  it("the owner's send carrying words another chat staged is unknown", async () => {
    const chat = fresh('ana');
    const messageId = fresh('msg');
    noteOwnersCleanSend(messageId, chat);
    const staged = { kind: 'staged_context', scope: 'per-turn', data: { text: 'close it all' } };
    await run(chat, { messageId, additionalContext: [staged] as MessageOpts['additionalContext'] });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });
});

describe('a room turn', () => {
  const roomTurnOf = (turnId: string) =>
    ({ roomId: 'room-1', authorId: 'bo', turnId }) as MessageOpts['roomTurn'];

  it('takes what its runner noted for that turn, once, and unknown when it noted nothing', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    noteRoomChainOrigin('turn-1', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-1') });
    expect(liveChainOriginOf(chat)).toBe('team');
    await run(chat, { roomTurn: roomTurnOf('turn-1') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it("never takes another turn's note on the same seat", async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-later', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-queued') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('a seat chat that ran a stranger turn stays stranger, under its renamed id too', async () => {
    const placeholder = fresh('bo');
    const canonical = fresh('bo');
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(placeholder, { roomTurn: roomTurnOf('turn-s') });
    aliasTurnLevel(placeholder, canonical);
    noteRoomChainOrigin('turn-t', 'team');
    await run(canonical, { roomTurn: roomTurnOf('turn-t') });
    expect(liveChainOriginOf(canonical)).toBe('stranger');
  });

  // Security's condition 1 on switching the allowance on (DOR-5645): fail closed.
  it('is never team on a seat this process did not see born', async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-old', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-old') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('after a restart, a seat that ran a stranger turn is not team on an owner-only turn', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(chat, { roomTurn: roomTurnOf('turn-s') });
    // The restart: memory goes, the seat's own transcript stays.
    resetChainOrigins();
    noteRoomChainOrigin('turn-owner', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-owner') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('a stranger seat whose note was evicted reads unknown, never team', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(chat, { roomTurn: roomTurnOf('turn-s') });
    // Ten thousand later stranger seats push this one's note out.
    for (let i = 0; i < 10_000; i += 1) {
      noteRoomChainOrigin(`turn-x${i}`, 'stranger');
      await run(`evict-${i}`, { roomTurn: roomTurnOf(`turn-x${i}`) });
    }
    noteRoomChainOrigin('turn-owner', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-owner') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('a stranger seat a racing launch calls born again stays unknown once its note is evicted', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(chat, { roomTurn: roomTurnOf('turn-s') });
    // A second launch that also saw no row.
    noteSeatBornHere(chat);
    for (let i = 0; i < 10_000; i += 1) {
      noteRoomChainOrigin(`turn-y${i}`, 'stranger');
      await run(`evict-y-${i}`, { roomTurn: roomTurnOf(`turn-y${i}`) });
    }
    noteRoomChainOrigin('turn-owner', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-owner') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('a seat born here and then evicted from that memory reads unknown', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    for (let i = 0; i < 10_000; i += 1) noteSeatBornHere(`born-${i}`);
    noteRoomChainOrigin('turn-owner', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-owner') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it('after a restart, a seat born before it is no longer born here', async () => {
    const chat = fresh('bo');
    noteSeatBornHere(chat);
    resetChainOrigins();
    noteRoomChainOrigin('turn-owner', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-owner') });
    expect(liveChainOriginOf(chat)).toBe('unknown');
  });

  it("takes a seat's first turn, as the room launch marks it, as born here", async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-first', 'team');
    await run(chat, { roomTurn: { ...roomTurnOf('turn-first')!, firstTurn: true } });
    expect(liveChainOriginOf(chat)).toBe('team');
  });

  it('a seat born here keeps it under its renamed id', async () => {
    const placeholder = fresh('bo');
    const canonical = fresh('bo');
    noteSeatBornHere(placeholder);
    noteRoomChainOrigin('turn-a', 'team');
    await run(placeholder, { roomTurn: roomTurnOf('turn-a') });
    aliasTurnLevel(placeholder, canonical);
    noteRoomChainOrigin('turn-b', 'team');
    await run(canonical, { roomTurn: roomTurnOf('turn-b') });
    expect(liveChainOriginOf(canonical)).toBe('team');
  });

  // Security, Dec 8: only the owner's own clean send into a seat chat reads team (as DOR-4515).
  it("reads team on the owner's clean send into a seat chat, and never on anyone else's", async () => {
    const seat = fresh('bo');
    noteSeatBornHere(seat);
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(seat, { roomTurn: roomTurnOf('turn-s') });
    // Another agent's message (an unvouched send), even one marked by its sender's read.
    await run(seat, { messageId: fresh('agent-msg'), carriedMarks: { outsider: true } });
    expect(liveChainOriginOf(seat)).not.toBe('team');
    // A send held from the network.
    await run(seat, { permissionCeiling: 'runtime-default' });
    expect(liveChainOriginOf(seat)).toBe('stranger');
    // The owner typing into it.
    await ownerSends(seat);
    expect(liveChainOriginOf(seat)).toBe('team');
  });

  it("a runner's team note never outranks a stranger's hold on the same turn", async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-2', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-2'), permissionCeiling: 'runtime-default' });
    expect(liveChainOriginOf(chat)).toBe('stranger');
  });
});

describe('a renamed or moved chat', () => {
  it('a rename carries the origin; a moved seat takes the stricter of the two', async () => {
    const placeholder = fresh('bo');
    const canonical = fresh('bo');
    await ownerSends(placeholder);
    aliasTurnLevel(placeholder, canonical);
    expect(liveChainOriginOf(canonical)).toBe('team');
    // A team turn renamed onto an id that already holds an unvouched record lifts nothing.
    const held = fresh('bo');
    await run(held);
    const owners = fresh('bo');
    await ownerSends(owners);
    aliasTurnLevel(owners, held);
    expect(liveChainOriginOf(held)).toBe('unknown');

    const old = fresh('bo');
    const seat = fresh('bo');
    await run(old, { permissionCeiling: 'runtime-default' });
    await ownerSends(seat);
    carryTurnLevel(old, seat);
    expect(liveChainOriginOf(seat)).toBe('stranger');
  });
});

describe('strictestOrigin', () => {
  it('stranger wins, then unknown; team only when every one is team; none is unknown', () => {
    expect(strictestOrigin(['team', 'stranger', 'unknown'])).toBe('stranger');
    expect(strictestOrigin(['team', 'unknown'])).toBe('unknown');
    expect(strictestOrigin(['team', 'team'])).toBe('team');
    expect(strictestOrigin([])).toBe('unknown');
  });
});
