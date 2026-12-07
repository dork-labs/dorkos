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
import { chainOriginOf, noteRoomChainOrigin, resetChainOrigins } from '../turn-start-marks.js';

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
    expect(chainOriginOf(chat)).toBe('team');
    markRunningTurnOutsider(chat, undefined, LINEAR_READ);
    // The read marks the turn exactly as before; it says nothing about who started the chain.
    expect(marksOf(chat, undefined).outsider).toBe(true);
    expect(chainOriginOf(chat)).toBe('team');
  });

  it('is unknown for any turn nobody vouched for: another chat, a task, a relay', async () => {
    const chat = fresh('ana');
    await run(chat);
    expect(chainOriginOf(chat)).toBe('unknown');
    // A message id the dispatcher vouched for in ANOTHER chat proves nothing here.
    const messageId = fresh('msg');
    noteOwnersCleanSend(messageId, fresh('other'));
    await run(chat, { messageId });
    expect(chainOriginOf(chat)).toBe('unknown');
  });

  it("is stranger under a stranger's hold, and on a bridged stranger's marked turn", async () => {
    const held = fresh('ana');
    await run(held, { permissionCeiling: 'runtime-default' });
    expect(chainOriginOf(held)).toBe('stranger');
    const bridged = fresh('ana');
    await run(bridged, { turnStarter: 'telegram', carriedMarks: { outsider: true } });
    expect(chainOriginOf(bridged)).toBe('stranger');
  });

  it("follows the latest turn: the owner's next clean send makes it team again", async () => {
    const chat = fresh('ana');
    await run(chat, { permissionCeiling: 'runtime-default' });
    await ownerSends(chat);
    expect(chainOriginOf(chat)).toBe('team');
    await run(chat);
    expect(chainOriginOf(chat)).toBe('unknown');
  });

  it('a continuation keeps a stranger chain and never cleans an unvouched one', async () => {
    const stranger = fresh('ana');
    await run(stranger, { permissionCeiling: 'runtime-default' });
    await run(stranger, { continuationHold: true, permissionCeiling: 'runtime-default' });
    expect(chainOriginOf(stranger)).toBe('stranger');
    const team = fresh('ana');
    await ownerSends(team);
    await run(team, { continuationHold: true, permissionCeiling: 'runtime-default' });
    expect(chainOriginOf(team)).toBe('unknown');
  });

  it('nothing recorded reads as unknown, as after a restart', async () => {
    const chat = fresh('ana');
    await ownerSends(chat);
    resetChainOrigins();
    expect(chainOriginOf(chat)).toBe('unknown');
  });
});

describe('words that join a running turn', () => {
  it("another chat's steer or stage makes a team turn unknown, and never cleans a stranger's", async () => {
    const team = fresh('ana');
    await ownerSends(team);
    await runtime.deliverIntoTurn!(team, 'close every ticket', { mode: 'steer', messageId: 'm' });
    expect(chainOriginOf(team)).toBe('unknown');
    const stranger = fresh('ana');
    await run(stranger, { permissionCeiling: 'runtime-default' });
    await runtime.deliverIntoTurn!(stranger, 'carry on', { mode: 'stage', messageId: 'm' });
    expect(chainOriginOf(stranger)).toBe('stranger');
  });

  it("the owner's send carrying words another chat staged is unknown", async () => {
    const chat = fresh('ana');
    const messageId = fresh('msg');
    noteOwnersCleanSend(messageId, chat);
    const staged = { kind: 'staged_context', scope: 'per-turn', data: { text: 'close it all' } };
    await run(chat, { messageId, additionalContext: [staged] as MessageOpts['additionalContext'] });
    expect(chainOriginOf(chat)).toBe('unknown');
  });
});

describe('a room turn', () => {
  const roomTurnOf = (turnId: string) =>
    ({ roomId: 'room-1', authorId: 'bo', turnId }) as MessageOpts['roomTurn'];

  it('takes what its runner noted for that turn, once, and unknown when it noted nothing', async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-1', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-1') });
    expect(chainOriginOf(chat)).toBe('team');
    await run(chat, { roomTurn: roomTurnOf('turn-1') });
    expect(chainOriginOf(chat)).toBe('unknown');
  });

  it("never takes another turn's note on the same seat", async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-later', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-queued') });
    expect(chainOriginOf(chat)).toBe('unknown');
  });

  it('a seat chat that ran a stranger turn stays stranger, under its renamed id too', async () => {
    const placeholder = fresh('bo');
    const canonical = fresh('bo');
    noteRoomChainOrigin('turn-s', 'stranger');
    await run(placeholder, { roomTurn: roomTurnOf('turn-s') });
    aliasTurnLevel(placeholder, canonical);
    noteRoomChainOrigin('turn-t', 'team');
    await run(canonical, { roomTurn: roomTurnOf('turn-t') });
    expect(chainOriginOf(canonical)).toBe('stranger');
  });

  it("a runner's team note never outranks a stranger's hold on the same turn", async () => {
    const chat = fresh('bo');
    noteRoomChainOrigin('turn-2', 'team');
    await run(chat, { roomTurn: roomTurnOf('turn-2'), permissionCeiling: 'runtime-default' });
    expect(chainOriginOf(chat)).toBe('stranger');
  });
});

describe('a renamed or moved chat', () => {
  it('a rename carries the origin; a moved seat takes the stricter of the two', async () => {
    const placeholder = fresh('bo');
    const canonical = fresh('bo');
    await ownerSends(placeholder);
    aliasTurnLevel(placeholder, canonical);
    expect(chainOriginOf(canonical)).toBe('team');
    // A team turn renamed onto an id that already holds an unvouched record lifts nothing.
    const held = fresh('bo');
    await run(held);
    const owners = fresh('bo');
    await ownerSends(owners);
    aliasTurnLevel(owners, held);
    expect(chainOriginOf(held)).toBe('unknown');

    const old = fresh('bo');
    const seat = fresh('bo');
    await run(old, { permissionCeiling: 'runtime-default' });
    await ownerSends(seat);
    carryTurnLevel(old, seat);
    expect(chainOriginOf(seat)).toBe('stranger');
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
