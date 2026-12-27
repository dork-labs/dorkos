/**
 * `http.callerFacts: ['messageSender']`: an accepted message is tied to the sign-in that sent it,
 * so signing that device out takes it back, and the handler never learns which sign-in it was.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { session } from '@dorkos/db';
import { endSession } from '../../services/core/auth/sessions/live-connections.js';
import { resetSignedInTurnsForTests } from '../../services/core/auth/sessions/signed-in-turns.js';
import { callerFactsHarness } from './caller-facts-harness.js';

const withdrawn: string[] = [];
let sent = 0;
const { answers, install } = callerFactsHarness(
  ['messageSender'],
  ({ messageSender }) => {
    const n = ++sent;
    const accepted = { canonicalId: 'chat-1', outcome: { messageId: `message-${n}` } };
    messageSender!.accepted(
      { accepted, sessionId: 'chat-asked', clientId: 'window-1', runId: `run-${n}` },
      (id) => withdrawn.push(id) > 0
    );
    return Object.keys(messageSender!);
  },
  () => null
);
afterEach(() => resetSignedInTurnsForTests());

/** Sign every device out. */
function endEverySignIn(): void {
  const rows = install.stores().db.select({ id: session.id }).from(session).all();
  expect(rows.length).toBeGreaterThan(0);
  for (const { id } of rows) endSession(id);
}

describe('http.callerFacts, who sent an accepted message', () => {
  it('takes back what a sign-in sent when it ends, and nothing a key sent', async () => {
    for (const kind of ['program key', 'person, login on'] as const) {
      const [, rest, invoke] = await answers({ kind, headers: {} });
      // What it is handed back is only that it may record: no sign-in, window or key.
      expect([kind, rest!.told, invoke!.told]).toEqual([kind, ['accepted'], ['accepted']]);
    }
    expect(withdrawn).toEqual([]);
    endEverySignIn();
    // The key's two were the first and second.
    expect(new Set(withdrawn)).toEqual(new Set(['message-3', 'run-3', 'message-4', 'run-4']));
  });
});
