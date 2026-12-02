/**
 * Who used an account's window (DOR-3590): the roll-up of spin-offs to the
 * chat that started them, the split by agent, and the estimated shares.
 * Every name and id is made up.
 */
import { describe, expect, it } from 'vitest';
import { breakDownUsage, type BreakdownFacts, type ChatTokens } from '../usage-breakdown.js';

const ROSTER = [
  { id: 'agent-builder', name: 'Builder', projectPath: '/work/builder' },
  { id: 'agent-scribe', name: 'Scribe', projectPath: '/work/scribe' },
];

/** Tokens with only output set, so each chat's weight is easy to read. */
const out = (output: number): ChatTokens => ({ input: 0, output, cacheRead: 0, cacheWrite: 0 });

function facts(over: Partial<BreakdownFacts>): BreakdownFacts {
  return {
    tokens: new Map(),
    starterOf: new Map(),
    agentPathOf: new Map(),
    roster: ROSTER,
    readable: new Set(['parent', 'scribe-chat', 'terminal-chat']),
    usedPct: 60,
    limit: 25,
    ...over,
  };
}

describe('breakDownUsage', () => {
  it("rolls a spin-off's tokens, and its own spin-off's, up to the chat that started them", () => {
    const result = breakDownUsage(
      facts({
        // `parent` spent nothing in the window; its spin-offs did.
        tokens: new Map([
          ['spin-1', out(100)],
          ['spin-2', out(50)],
        ]),
        starterOf: new Map([
          ['spin-1', 'parent'],
          ['spin-2', 'spin-1'],
        ]),
        agentPathOf: new Map([['parent', '/work/builder']]),
      })
    );

    expect(result.chats).toEqual([
      expect.objectContaining({ chatId: 'parent', agentId: 'agent-builder', spinOffs: 2 }),
    ]);
    expect(result.chats[0]!.tokens.output).toBe(150);
    expect(result.agents).toEqual([
      expect.objectContaining({ agentId: 'agent-builder', name: 'Builder', chats: 2 }),
    ]);
  });

  it("counts a spin-off in a folder no agent owns toward its starter's agent", () => {
    const result = breakDownUsage(
      facts({
        tokens: new Map([
          ['parent', out(10)],
          ['loose-folder-chat', out(30)],
        ]),
        starterOf: new Map([['loose-folder-chat', 'parent']]),
        // The spin-off has no agent of its own: its folder is no agent's.
        agentPathOf: new Map([['parent', '/work/builder']]),
      })
    );

    expect(result.agents.map((a) => [a.agentId, a.tokens.output])).toEqual([['agent-builder', 40]]);
  });

  it('splits by agent, heaviest first, with chats no agent owns under none', () => {
    const result = breakDownUsage(
      facts({
        tokens: new Map([
          ['scribe-chat', out(10)],
          ['terminal-chat', out(30)],
        ]),
        agentPathOf: new Map([['scribe-chat', '/work/scribe']]),
      })
    );

    expect(result.agents.map((a) => a.agentId)).toEqual([null, 'agent-scribe']);
    expect(result.chats.map((c) => c.chatId)).toEqual(['terminal-chat', 'scribe-chat']);
  });

  it("estimates shares from weighted tokens, never adding up to more than the window's used percent", () => {
    const result = breakDownUsage(
      facts({
        // Three chats of 3 output tokens (5x each) and one heavy cache reader (0.1x each).
        tokens: new Map([
          ['a', out(3)],
          ['b', out(3)],
          ['c', out(3)],
          ['d', { input: 0, output: 0, cacheRead: 1_000, cacheWrite: 0 }],
        ]),
        readable: new Set(['a', 'b', 'c', 'd']),
        usedPct: 100,
      })
    );

    const chatShares = result.chats.map((c) => c.sharePct!);
    const agentShares = result.agents.map((a) => a.sharePct!);
    expect(chatShares.reduce((sum, s) => sum + s, 0)).toBeLessThanOrEqual(100);
    expect(agentShares.reduce((sum, s) => sum + s, 0)).toBeLessThanOrEqual(100);
    // 1,000 cache reads weigh 100 of 145; each chat of 3 output tokens weighs 15.
    expect(result.chats[0]).toMatchObject({ chatId: 'd', sharePct: 68.9 });
    expect(result.chats[1]!.sharePct).toBe(10.3);
    expect(result.total.tokens.total).toBe(1_009);
  });

  it('gives every share as null, never 0, when the window has no reading', () => {
    const result = breakDownUsage(
      facts({ tokens: new Map([['scribe-chat', out(5)]]), usedPct: null })
    );

    expect(result.chats[0]!.sharePct).toBeNull();
    expect(result.agents[0]!.sharePct).toBeNull();
  });

  it('lists a chat the reader may not read without its id, still under its agent', () => {
    const result = breakDownUsage(
      facts({
        tokens: new Map([['own-chat', out(8)]]),
        agentPathOf: new Map([['own-chat', '/work/scribe']]),
        readable: new Set(),
      })
    );

    expect(result.chats).toEqual([
      expect.objectContaining({ chatId: null, private: true, agentId: 'agent-scribe' }),
    ]);
    expect(result.agents[0]!.agentId).toBe('agent-scribe');
  });

  it('adds up the chats past the list in moreChats, spin-offs included', () => {
    const result = breakDownUsage(
      facts({
        tokens: new Map([
          ['parent', out(50)],
          ['small', out(2)],
          ['small-spin', out(1)],
        ]),
        starterOf: new Map([['small-spin', 'small']]),
        readable: new Set(['parent', 'small']),
        limit: 1,
      })
    );

    expect(result.chats.map((c) => c.chatId)).toEqual(['parent']);
    expect(result.moreChats).toMatchObject({ chats: 2, tokens: { output: 3 } });
    expect(result.total.chats).toBe(3);
  });

  it('follows a chain of starters that loops back without hanging', () => {
    const result = breakDownUsage(
      facts({
        tokens: new Map([['a', out(1)]]),
        starterOf: new Map([
          ['a', 'b'],
          ['b', 'a'],
        ]),
        readable: new Set(['a', 'b']),
      })
    );

    expect(result.chats).toHaveLength(1);
  });
});
