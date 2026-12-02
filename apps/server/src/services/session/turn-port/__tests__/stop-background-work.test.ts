import { afterEach, describe, expect, it } from 'vitest';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import { stopChatBackground } from '../stop-background-work.js';
import { formatBackgroundStopped } from '../../../runtimes/shared/prose/background-stopped-block.js';
import {
  noteBackgroundStopped,
  resetBackgroundStopped,
  restoreBackgroundStopped,
  takeBackgroundStoppedForTurn,
} from '../../turn-cutoff/background-stopped.js';

const AT = Date.UTC(2026, 10, 30, 21, 5, 0);
const runtime = (answer: 'none' | 'ended' | 'may-remain') => async () => ({
  stopBackgroundWork: async () => answer,
});
const owedTo = (chat: string) => {
  const bag: AdditionalContext = [];
  takeBackgroundStoppedForTurn(bag, chat);
  return bag;
};

afterEach(() => resetBackgroundStopped());

describe('the computer face: Stop all background work (DOR-3844)', () => {
  it('answers unsupported, never silence, for a computer or runtime that cannot say', async () => {
    await expect(stopChatBackground(undefined, 'chat-a')).resolves.toBe('unsupported');
    await expect(stopChatBackground(async () => ({}), 'chat-a')).resolves.toBe('unsupported');
    expect(owedTo('chat-a')).toEqual([]);
  });

  it('owes the next turn nothing when nothing was running', async () => {
    await expect(stopChatBackground(runtime('none'), 'chat-a')).resolves.toBe('none');
    expect(owedTo('chat-a')).toEqual([]);
  });

  it.each(['ended', 'may-remain'] as const)(
    'owes the next turn one note when it answers %s',
    async (answer) => {
      await expect(stopChatBackground(runtime(answer), 'chat-a', () => AT)).resolves.toBe(answer);
      expect(owedTo('chat-a')).toEqual([
        { kind: 'background_stopped', scope: 'per-turn', data: { answer, at: AT } },
      ]);
      expect(owedTo('chat-a')).toEqual([]); // taken once
    }
  );
});

describe("the agent's one-time note", () => {
  it('never says the work stopped when some may still be running', () => {
    const text = formatBackgroundStopped({ answer: 'may-remain', at: AT });
    expect(text).toContain('some of it may still be running');
    expect(text).not.toContain('All of it stopped');
    expect(formatBackgroundStopped({ answer: 'ended', at: AT })).toContain('All of it stopped.');
  });

  it('comes back when a dispatch took it but never ran, unless a newer one was noted', () => {
    noteBackgroundStopped('chat-a', { answer: 'ended', at: AT });
    const taken = owedTo('chat-a')[0]!;
    restoreBackgroundStopped('chat-a', { answer: 'ended', at: AT });
    expect(owedTo('chat-a')).toEqual([taken]);
    noteBackgroundStopped('chat-a', { answer: 'may-remain', at: AT + 1 });
    restoreBackgroundStopped('chat-a', { answer: 'ended', at: AT });
    expect(owedTo('chat-a')[0]).toMatchObject({ data: { answer: 'may-remain' } });
  });
});
