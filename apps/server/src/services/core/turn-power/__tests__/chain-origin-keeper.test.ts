/**
 * The level seam reaches who started a chat's chain only through a keeper boot hands in. With none
 * (before boot, or on a computer with no space side) nobody is ever taken for the team.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL } from '@dorkos/shared/permission-semantics';
import { wireChainOrigins } from '../chain-origin/origin-seam.js';
import { turnMomentOf } from '../chain-origin/turn-moment.js';
import { advanceTurnSerial } from '../turn-serials.js';
import {
  chainOriginOf,
  liveChainOriginOf,
  loosenOriginOnDelivery,
  noteChainOriginAtStart,
  originHandedOn,
  resetChainOrigins,
  setChainOriginKeeper,
  startTakesOutsideTextSwitch,
} from '../turn-start-marks.js';

/** A plain start, which a wired keeper lets take the "Outside text" switch. */
const start = (chat: string) => noteChainOriginAtStart(chat, {}, READ_ONLY_LEVEL);

/** A runtime whose one turn waits on nothing. */
function runtime(): AgentRuntime {
  async function* turn() {
    yield 'event';
  }
  return { sendMessage: () => turn() } as unknown as AgentRuntime;
}

afterEach(() => {
  wireChainOrigins(undefined);
  resetChainOrigins();
});

describe('the chain origin keeper', () => {
  it('reads every chat as unknown, and lets no switch through, until one is wired', () => {
    setChainOriginKeeper(undefined);
    start('chat-a');
    expect(chainOriginOf('chat-a')).toBe('unknown');
    expect(liveChainOriginOf('chat-a')).toBe('unknown');
    expect(startTakesOutsideTextSwitch('chat-a')).toBe(false);
    expect(originHandedOn('team', '/agents/one')).toBe('unknown');

    // The same start with the keeper in place: the answers above come from its absence.
    wireChainOrigins(undefined);
    start('chat-a');
    expect(startTakesOutsideTextSwitch('chat-a')).toBe(true);
  });

  it('follows a runtime wrapped before the keeper was wired', async () => {
    setChainOriginKeeper(undefined);
    const wrapped = loosenOriginOnDelivery(runtime());
    wireChainOrigins(undefined);
    advanceTurnSerial(['chat-b']);
    const events = wrapped.sendMessage('chat-b', 'hello');
    expect(turnMomentOf('chat-b')).toBeDefined();
    for await (const _ of events);
    expect(turnMomentOf('chat-b')).toBeUndefined();
  });
});
