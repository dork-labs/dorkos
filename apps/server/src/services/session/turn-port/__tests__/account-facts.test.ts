/**
 * The computer face's account facts (DOR-5190): it answers what startup's
 * reader says, counting the turns it holds on each account, so two runs let go
 * close together do not both land on the last account with room. Without a
 * reader nothing is known.
 */
import { describe, expect, it } from 'vitest';
import { wireOriginOf, type TurnOrigin, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { TurnAccountFactsQuestion } from '@dorkos/shared/turn-account';
import { createComputerTurnPort } from '../computer-turn-port.js';

const QUESTION: TurnAccountFactsQuestion = {
  sessionId: 'chat-fern',
  runtime: 'claude-code',
  cwd: '/demo/agents/fern',
};

/** A run the face takes and keeps launching (its launch never answers). */
function request(runId: string, accountRef: string): TurnStartRequest {
  const origin: TurnOrigin = { kind: 'resume' };
  return {
    runId,
    attempt: 1,
    sessionId: `chat-${runId}`,
    content: 'carry on',
    tier: 'owner',
    origin,
    wireOrigin: wireOriginOf(origin),
    accountRef,
  } as TurnStartRequest;
}

describe('the computer face’s account facts', () => {
  it('counts the turns it holds on an account, and lets go of one it no longer holds', async () => {
    let counted: number[] = [];
    let release: () => void = () => {};
    const face = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
      dispatch: () =>
        new Promise((resolve) => {
          release = () => resolve({ refused: 'UNKNOWN_RUNTIME', message: 'gone' } as never);
        }),
      billsPerToken: () => false,
      accountFacts: async (_question, liveRunsOn) => {
        counted = [liveRunsOn('orchard'), liveRunsOn('quarry')];
        return { ledger: false };
      },
    });

    void face.start(request('01KACCNTRVN000000000000001', 'orchard'));
    void face.start(request('01KACCNTRVN000000000000002', 'orchard'));
    await face.accountFacts!(QUESTION);
    expect(counted).toEqual([2, 0]);

    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await face.accountFacts!(QUESTION);
    expect(counted).toEqual([1, 0]);
  });

  // DOR-3248: an automatic move never lands on anything that bills.
  it('knows nothing, so nothing moves, when every launch here bills per token or that is unknown', async () => {
    let asked = 0;
    const reader = async () => {
      asked += 1;
      return { ledger: false } as const;
    };
    const base = {
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
      accountFacts: reader,
    };
    expect(
      await createComputerTurnPort({ ...base, billsPerToken: () => true }).accountFacts!(QUESTION)
    ).toEqual({ ledger: false });
    expect(await createComputerTurnPort(base).accountFacts!(QUESTION)).toEqual({ ledger: false });
    expect(asked).toBe(0);
    await createComputerTurnPort({ ...base, billsPerToken: () => false }).accountFacts!(QUESTION);
    expect(asked).toBe(1);
  });

  it('knows nothing without a reader, and nothing when the reader fails', async () => {
    const bare = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
    });
    expect(await bare.accountFacts!(QUESTION)).toEqual({ ledger: false });

    const failing = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
      billsPerToken: () => false,
      accountFacts: async () => {
        throw new Error('the usage store is gone');
      },
    });
    expect(await failing.accountFacts!(QUESTION)).toEqual({ ledger: false });
  });
});
