/**
 * A steer and a stage carry where their words came from to the runtime
 * (`MessageOpts.wordsFrom`, #6182): `deliverSteer` and `deliverStage` are the
 * only two paths to `deliverIntoTurn`, so a field either drops never reaches
 * Claude's auto mode label.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { deliverStage, deliverSteer, resetMessageDispatcher } from '../message-dispatcher.js';
import { disposeProjector } from '../session-state-projector.js';

const SESSION = '00000000-0000-4000-8000-00000000c182';
const TAB = 'window-a';

afterEach(() => {
  resetMessageDispatcher();
  disposeProjector(SESSION);
});

describe('words that are not the owner’s reach deliverIntoTurn', () => {
  it('on a steer and on a stage', async () => {
    const runtime = new FakeAgentRuntime();
    runtime.getInternalSessionId.mockReturnValue(undefined);
    runtime.isLocked.mockReturnValue(false);
    const base = { sessionId: SESSION, clientId: TAB, runtime, wordsFrom: 'outside' as const };

    await deliverSteer({ ...base, content: 'a mini app steers', messageId: 'steer-1' });
    await deliverStage({ ...base, content: 'a mini app stages', messageId: 'stage-1' });

    expect(runtime.deliverIntoTurn.mock.calls).toEqual([
      [
        SESSION,
        'a mini app steers',
        expect.objectContaining({ mode: 'steer', wordsFrom: 'outside' }),
      ],
      [
        SESSION,
        'a mini app stages',
        expect.objectContaining({ mode: 'stage', wordsFrom: 'outside' }),
      ],
    ]);
  });
});
