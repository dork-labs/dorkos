import { describe, expect, it } from 'vitest';
import {
  originCarriesOutsideWords,
  TURN_ORIGIN_KINDS,
  TurnOriginSchema,
  type TurnOrigin,
} from '../turn-port.js';

/** Every kind as a value: bare kinds alone, the two with fields filled in. */
function originOf(kind: TurnOrigin['kind']): TurnOrigin {
  if (kind === 'room') return { kind, externalAuthor: false };
  return TurnOriginSchema.parse({ kind });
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
