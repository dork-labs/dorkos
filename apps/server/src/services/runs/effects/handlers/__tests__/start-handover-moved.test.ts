/**
 * An agent that moves to another computer just as its run is handed to this
 * Mac (spec `space-computer-contract` §9, W18): the hand-over looks again at
 * its last step, so the run waits and this Mac's face never takes it.
 */
import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { createRunRecord } from '../../../index.js';
import type { TurnEffect } from '../../effect-store.js';
import { handTo } from '../start-handover.js';
import type { StartTurnDeps } from '../start-turn.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';

describe('a run whose agent moves away as it is handed over', () => {
  it.each([
    ['moves', true, []],
    ['stays', false, ['started here']],
  ] as const)('%s', async (_label, moves, taken) => {
    const { store, starts } = createRunRecord(createTestDb(), {
      epoch: 'home-boot',
      ownerHolds: () => true,
    });
    const run = store.create({
      chatKey: 'chat-1',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: AGENT,
    });
    const started: string[] = [];
    let asked = 0;
    const deps = {
      runs: store,
      starts,
      computer: () => ({
        start: async () => {
          started.push('started here');
          return { accepted: true };
        },
      }),
      remote: {
        bindingOf: () => undefined,
        boundHere: () => false,
        agentOfChat: () => AGENT,
        computerOfHost: () => 'c1',
        // Here when the remote hand-over asks; moved by the time this Mac would take it.
        placementOf: () =>
          asked++ > 0 && moves ? { computerId: 'c1', hostId: 'dork:host:x', moving: false } : null,
      },
    } as unknown as StartTurnDeps;
    const request = {
      runId: run.id,
      attempt: 1,
      sessionId: 'chat-1',
      agentId: AGENT,
      content: 'Deploy the fix.',
      origin: { kind: 'resume' },
    } as TurnStartRequest;
    const answer = await handTo(
      deps,
      { attempts: 0 } as TurnEffect,
      { now: () => 1_000 } as never,
      request
    );
    expect(started).toEqual(taken);
    if (moves) expect(answer).toEqual({ kind: 'wait', retryAt: expect.any(Number) });
    else expect(answer).toEqual({ accepted: true });
  });
});
