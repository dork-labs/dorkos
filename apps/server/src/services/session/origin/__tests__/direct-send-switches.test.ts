/**
 * Every switch over a chat's launch origin answers `direct-send` as spec
 * `send-to-an-agent` §6.4 says (P40): the owner reads the chat, here and from
 * the web; mini apps and other chats cannot reach it by id; and the local
 * browser's outside-turn check reads the run's starting marks, never the kind.
 */
import { describe, expect, it } from 'vitest';
import { MESSAGEABLE_ORIGINS } from '@dorkos/shared/turn-port';
import { relayServesLaunchOrigin } from '../../../core/session-relay/relay-serves.js';
import { CHAT_SENDABLE_ORIGINS } from '../../../conversations/chat-messages/chat-target.js';
import { liveOutsideTurnCheck } from '../../../../startup/steps/permissions/local-browser-outside-turn.js';
import { sessionVisibilityForOrigin } from '../turn-origin.js';

/** The outside-turn check for a direct send's chat whose run started `start`. */
function outsideTurnOf(start: 'marked' | 'clean') {
  return liveOutsideTurnCheck({
    agentPathOf: async () => null,
    launchOriginOf: () => 'direct-send',
    marksOf: () => ({}),
    startedMarked: () => start,
  })('chat-1');
}

describe('a direct send’s chat', () => {
  it('is read by its participants, and the session relay serves it to the owner', () => {
    expect(sessionVisibilityForOrigin('direct-send')).toBe('participants');
    expect(relayServesLaunchOrigin('direct-send')).toBe(true);
  });

  it('cannot be reached by id from a mini app or another chat', () => {
    expect(MESSAGEABLE_ORIGINS.has('direct-send')).toBe(false);
    expect(CHAT_SENDABLE_ORIGINS.has('direct-send')).toBe(false);
  });

  it('is an outsider’s turn for the local browser only when its run started marked', async () => {
    await expect(outsideTurnOf('marked')).resolves.toBe('outsider_turn');
    await expect(outsideTurnOf('clean')).resolves.toBeNull();
  });
});
