import { describe, expect, it } from 'vitest';
import {
  originCarriesOutsideWords,
  personTyped,
  TURN_ORIGIN_KINDS,
  TurnOriginSchema,
  wireOriginOf,
  wordsWaitInComposer,
  type DirectSendCaller,
  type TurnOrigin,
} from '../turn-port.js';

/** Every kind as a value: bare kinds alone, those with fields filled in unmarked. */
function originOf(kind: TurnOrigin['kind']): TurnOrigin {
  if (kind === 'room') return { kind, externalAuthor: false };
  if (kind === 'direct-send') return { kind, caller: 'person', wordsTrusted: true, marked: false };
  return TurnOriginSchema.parse({ kind });
}

/** A direct send from `caller`, with the fields the handler would fill. */
function directSend(caller: DirectSendCaller, wordsTrusted: boolean, marked = false): TurnOrigin {
  return { kind: 'direct-send', caller, wordsTrusted, marked };
}

describe('originCarriesOutsideWords (spec one-wake-and-watchers §6.4)', () => {
  it('marks a watcher wake, always', () => {
    expect(originCarriesOutsideWords({ kind: 'watcher-wake' })).toBe(true);
  });

  it('keeps today’s outside origins and nothing else', () => {
    // Fails if a new member is marked, or an existing one loses its mark.
    const marked = TURN_ORIGIN_KINDS.filter((kind) => originCarriesOutsideWords(originOf(kind)));
    expect(marked.sort()).toEqual(
      [
        'connector-event',
        'extension-message',
        'extension-start',
        'outside-sender',
        'watcher-wake',
      ].sort()
    );
  });

  it('marks a room turn exactly when its author is from outside', () => {
    expect(originCarriesOutsideWords({ kind: 'room', externalAuthor: true })).toBe(true);
    expect(originCarriesOutsideWords({ kind: 'room', externalAuthor: false })).toBe(false);
  });

  it('parses a watcher wake as a bare origin', () => {
    expect(TurnOriginSchema.parse({ kind: 'watcher-wake' })).toEqual({ kind: 'watcher-wake' });
    expect(TurnOriginSchema.safeParse({ kind: 'watcher-wake', app: 'x' }).success).toBe(false);
  });
});

describe('a direct send’s rules (spec send-to-an-agent §7.1, §7.2, P30)', () => {
  it('marks an untrusted program and a peer, and nobody else unless marked', () => {
    expect(originCarriesOutsideWords(directSend('program', false))).toBe(true);
    expect(originCarriesOutsideWords(directSend('peer', false))).toBe(true);
    expect(originCarriesOutsideWords(directSend('program', true))).toBe(false);
    expect(originCarriesOutsideWords(directSend('person', true))).toBe(false);
    expect(originCarriesOutsideWords(directSend('agent', false))).toBe(false);
  });

  it('keeps the mark an agent caller’s own turn carried', () => {
    expect(originCarriesOutsideWords(directSend('agent', false, true))).toBe(true);
  });

  it('travels as chat, waits in the composer, and is typed only by the person', () => {
    for (const caller of ['person', 'program', 'agent', 'peer'] as const) {
      const origin = directSend(caller, caller === 'person');
      expect(wireOriginOf(origin)).toBe('chat');
      expect(wordsWaitInComposer({ origin })).toBe(true);
      expect(personTyped(origin)).toBe(caller === 'person');
    }
  });

  it('refuses a caller kind it does not know, or a missing field', () => {
    const base = { kind: 'direct-send', caller: 'program', wordsTrusted: false, marked: false };
    expect(TurnOriginSchema.safeParse(base).success).toBe(true);
    expect(TurnOriginSchema.safeParse({ ...base, caller: 'app' }).success).toBe(false);
    expect(TurnOriginSchema.safeParse({ ...base, marked: undefined }).success).toBe(false);
  });
});
