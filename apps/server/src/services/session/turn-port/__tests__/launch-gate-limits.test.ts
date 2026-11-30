/**
 * A continuation reads its sender's limits at its chain's first run (spec
 * `turns-survive-restarts` §7.3; Security on #4653). When the gate cannot say
 * which run that is, the message is held, never unbounded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { setLaunchGate } from '../launch-gate.js';
import {
  launchCarriesHold,
  launchCarriesWords,
  launchCeiling,
  setQueuedChatCeilingResolver,
  setQueuedChatHoldResolver,
  setQueuedChatWordsResolver,
} from '../../message-dispatcher/state.js';

const fromChat = chatClientId('6f0f3c1e-0000-4000-8000-00000000c4a9');

afterEach(() => {
  setLaunchGate(undefined);
  setQueuedChatCeilingResolver(undefined);
  setQueuedChatHoldResolver(undefined);
  setQueuedChatWordsResolver(undefined);
});

describe('a chat-sent message whose first run the gate cannot find', () => {
  it('is held: the default ceiling, the outsider mark and the note', () => {
    // Purpose: fails if a failed lookup lets a continuation run without its sender's limits.
    setLaunchGate({
      holds: () => false,
      firstRunOf: () => {
        throw new Error('database is locked');
      },
    });
    setQueuedChatCeilingResolver(() => undefined);
    setQueuedChatHoldResolver(() => false);
    setQueuedChatWordsResolver(() => false);

    expect(launchCeiling(fromChat, 'run-2', undefined)).toBe('runtime-default');
    expect(launchCarriesHold(fromChat, 'run-2')).toBe(true);
    expect(launchCarriesWords(fromChat, 'run-2')).toBe(true);
    // A message no chat sent reads nothing from a chat's receipt either way.
    expect(launchCeiling('web-window-1', 'run-2', undefined)).toBeUndefined();
    expect(launchCarriesHold('web-window-1', 'run-2')).toBe(false);
  });

  it('reads its limits at the first run when the gate answers', () => {
    setLaunchGate({ holds: () => false, firstRunOf: (id) => (id === 'run-2' ? 'run-1' : id) });
    setQueuedChatCeilingResolver((id) => (id === 'run-1' ? 'runtime-default' : undefined));
    setQueuedChatHoldResolver((id) => id === 'run-1');
    setQueuedChatWordsResolver(() => false);

    expect(launchCeiling(fromChat, 'run-2', undefined)).toBe('runtime-default');
    expect(launchCarriesHold(fromChat, 'run-2')).toBe(true);
    expect(launchCarriesWords(fromChat, 'run-2')).toBe(false);
  });
});
