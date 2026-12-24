/**
 * Where a turn's words came from, as its origin says (Security's ruling, 2026-12-23). The launch
 * path carrying it to the runtime is pinned end to end for a mini app
 * (`runs/__tests__/extension-start-launch.test.ts`) and a watcher's wake
 * (`runs/__tests__/watcher-wake-delivery.test.ts`); this pins which origins say so.
 */
import { describe, expect, it } from 'vitest';
import { wordsFromOrigin } from '../turn-origin.js';

describe('wordsFromOrigin', () => {
  it.each([
    ['a mini app’s message', 'extension-message'],
    ['a mini app’s start', 'extension-start'],
    ['a watcher’s wake', 'watcher-wake'],
    ['an outside agent (A2A)', 'outside-sender'],
    ['a connected app’s event', 'connector-event'],
  ] as const)('says %s is from outside', (_name, kind) => {
    expect(wordsFromOrigin(kind)).toBe('outside');
  });

  it.each([
    ['the owner typing here', 'interactive'],
    ['the owner typing from the web', 'session-relay'],
    ['our own agent’s chat_send', 'chat-message'],
    ['our own agent’s launch', 'agent-launch'],
    ['a room post, which its marks decide', 'room'],
    ['a bridged chat, which its marks decide', 'relay-binding'],
  ] as const)('says nothing for %s', (_name, kind) => {
    expect(wordsFromOrigin(kind)).toBeUndefined();
  });
});
