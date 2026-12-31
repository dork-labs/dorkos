/**
 * Where a turn's words came from, as its origin says (Security's ruling, 2026-12-23). The launch
 * path carrying it to the runtime is pinned end to end for a mini app
 * (`runs/__tests__/extension-start-launch.test.ts`) and a watcher's wake
 * (`runs/__tests__/watcher-wake-delivery.test.ts`); this pins which origins say so.
 */
import { describe, expect, it } from 'vitest';
import { wordsFromSender, type TurnOrigin } from '../turn-origin.js';

describe('wordsFromOrigin', () => {
  it.each([
    ['a mini app’s message', 'extension-message'],
    ['a mini app’s start', 'extension-start'],
    ['a watcher’s wake', 'watcher-wake'],
    ['an outside agent (A2A)', 'outside-sender'],
    ['a connected app’s event', 'connector-event'],
  ] as const)('says %s is from outside', (_name, kind) => {
    expect(wordsFromSender({ kind } as TurnOrigin, 'person')).toBe('outside');
  });

  it.each([
    ['the owner typing here', 'interactive'],
    ['the owner typing from the web', 'session-relay'],
    ['our own agent’s chat_send', 'chat-message'],
    ['our own agent’s launch', 'agent-launch'],
    ['a room post, which its marks decide', 'room'],
    ['a bridged chat, which its marks decide', 'relay-binding'],
  ] as const)('says nothing for %s', (_name, kind) => {
    expect(wordsFromSender({ kind } as TurnOrigin, 'person')).toBeUndefined();
  });
});

describe('wordsFromSender', () => {
  const send = (caller: 'person' | 'program' | 'agent' | 'peer') =>
    ({ kind: 'direct-send', caller, wordsTrusted: false, marked: false }) as TurnOrigin;
  const typed = { kind: 'interactive' } as TurnOrigin;
  const app = { kind: 'extension-message' } as TurnOrigin;

  it.each([
    ['a key over the API', typed, 'program', 'program'],
    ['a key’s send to an agent', send('program'), undefined, 'program'],
    ['a caller with no key of its own', typed, 'unidentified', undefined],
    ['a peer’s send', send('peer'), undefined, undefined],
    ['an agent’s send', send('agent'), undefined, undefined],
    ['a person', typed, 'person', undefined],
    ['a mini app, whoever called', app, 'program', 'outside'],
  ])('%s', (_who, origin, launcher, from) => {
    expect(wordsFromSender(origin, launcher)).toBe(from);
  });
});
