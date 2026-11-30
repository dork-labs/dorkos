/**
 * The chat box's launch details on the port (spec `turns-survive-restarts`
 * §3.2, §3.8, T6c): plain data that survives a JSON round trip, and the one
 * rule of which starts' words wait in a composer.
 */
import { describe, expect, it } from 'vitest';
import { ChatBoxSchema } from '../turn-chat-box.js';
import { StartTurnInputSchema, wordsWaitInComposer } from '../turn-port.js';

const box = {
  window: 'web-7d1c2f00-0000-4000-8000-000000000001',
  disposition: 'stage',
  messageId: '7d1c2f00-0000-4000-8000-0000000000aa',
  clientContext: JSON.stringify({ queued: true }),
  workspace: {
    key: 'fix-tests',
    provider: 'worktree',
    caller: { trusted: false, requestedBy: 'Scout' },
  },
  personSource: {
    draft: {
      sessionId: '3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e',
      ownerId: 'local',
      sourceKind: 'person-agent',
      locationId: null,
      registeredAgentId: '01KHANDQVERAGENT0000000000',
      sourcePath: '/agents/scout',
      sourceCreatedAt: '2026-11-28T10:00:00.000Z',
    },
  },
} as const;

describe('the chat box on the port', () => {
  it('round-trips through JSON, nulls included', () => {
    expect(ChatBoxSchema.parse(JSON.parse(JSON.stringify(box)))).toEqual(box);
  });
  it('rides a start, and refuses a field it does not know', () => {
    const start = {
      sessionId: '3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e',
      content: 'hello',
      origin: { kind: 'interactive' },
      tier: 'owner',
      chatBox: box,
    };
    expect(StartTurnInputSchema.parse(JSON.parse(JSON.stringify(start))).chatBox).toEqual(box);
    expect(ChatBoxSchema.safeParse({ ...box, clientId: 'x' }).success).toBe(false);
    expect(ChatBoxSchema.safeParse({ window: '' }).success).toBe(false);
  });
});

describe('which words wait in a composer', () => {
  it('an agent’s message waits there only when it came by the chat box', () => {
    const agent = { kind: 'agent-launch' } as const;
    expect(wordsWaitInComposer({ origin: agent })).toBe(false);
    expect(wordsWaitInComposer({ origin: agent, chatBox: { window: 'w' } })).toBe(true);
    expect(wordsWaitInComposer({ origin: { kind: 'interactive' } })).toBe(true);
    expect(wordsWaitInComposer({ origin: { kind: 'heartbeat' } })).toBe(false);
  });

  it('a run with a deadline never waits there, whatever came with it (T7)', () => {
    // Purpose: fails if merging T6c's chat box let a wake with `notAfter` wait as a row,
    // which never expires by the clock.
    const notAfter = Date.parse('2026-11-30T12:00:00Z');
    expect(wordsWaitInComposer({ origin: { kind: 'interactive' }, notAfter })).toBe(false);
    expect(
      wordsWaitInComposer({ origin: { kind: 'agent-launch' }, chatBox: { window: 'w' }, notAfter })
    ).toBe(false);
    expect(wordsWaitInComposer({ origin: { kind: 'interactive' }, notAfter: null })).toBe(true);
  });
});
