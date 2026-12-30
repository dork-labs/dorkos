/**
 * The one sentence an Ask leads with: who is asking, and for which tool.
 */
import { describe, it, expect } from 'vitest';
import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import type { PendingInteractionDTO } from '@dorkos/shared/types';
import { askHeadline } from '../lib/ask-headline';

const NOW = Date.parse('2026-08-18T10:00:00.000Z');

/** One prompt from a session in `/projects/meeting-notes`. */
function ask(interaction: PendingInteractionDTO): InteractionPendingEvent {
  const agentPath = '/projects/meeting-notes';
  return { sessionId: 'session-1', cwd: '/projects/desk-7', agentPath, interaction };
}

/** A permission prompt, with only the fields a case cares about set. */
function approval(
  overrides: Partial<Extract<PendingInteractionDTO, { type: 'approval' }>> = {}
): PendingInteractionDTO {
  return {
    type: 'approval',
    id: 'tc-1',
    startedAt: NOW,
    remainingMs: 600_000,
    toolName: 'Edit',
    input: JSON.stringify({ file_path: '/projects/meeting-notes/standup.md' }),
    hasSuggestions: false,
    ...overrides,
  };
}

describe('askHeadline', () => {
  it('names the tool, whatever the prompt calls itself', () => {
    expect(askHeadline(ask(approval({ displayName: 'Tidy up' })), 'Meeting Notes')).toBe(
      'Meeting Notes wants to use Edit'
    );
  });

  it('names the MCP server a tool comes from', () => {
    const outside = approval({ toolName: 'mcp__made_up__create_issue' });
    expect(askHeadline(ask(outside), 'Meeting Notes')).toBe(
      'Meeting Notes wants to use Create Issue from Made Up'
    );
  });

  it('has one line for a question and one for an elicitation', () => {
    expect(
      askHeadline(
        ask({ type: 'question', id: 'q-1', startedAt: NOW, remainingMs: 600_000, questions: [] }),
        'Meeting Notes'
      )
    ).toBe('Meeting Notes has a question');

    expect(
      askHeadline(
        ask({
          type: 'elicitation',
          id: 'e-1',
          startedAt: NOW,
          remainingMs: 600_000,
          serverName: 'linear',
          message: 'Pick a team',
        }),
        'Meeting Notes'
      )
    ).toBe('Meeting Notes needs something from linear');
  });

  it('names the agent by its directory when nothing has resolved a name', () => {
    // The wire carries no name on purpose, so this is the floor every surface
    // falls back to rather than drawing a blank.
    expect(askHeadline(ask(approval()))).toBe('meeting-notes wants to use Edit');
  });
});
