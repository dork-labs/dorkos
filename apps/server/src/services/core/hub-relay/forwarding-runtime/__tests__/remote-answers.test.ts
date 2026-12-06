import { describe, expect, it } from 'vitest';
import { homeMessage } from '../remote-answers.js';

describe('remote messages', () => {
  it.each(['local_command_output', 'compaction'] as const)(
    'drops %s from a user message',
    (messageType) => {
      expect(
        homeMessage(
          { id: 'm1', role: 'user', content: 'hi', messageType },
          { type: 'remote:test', label: 'Test' }
        )
      ).toEqual({
        id: 'm1',
        role: 'user',
        content: 'hi',
        promptSource: { kind: 'external', label: 'Test' },
      });
    }
  );
});
