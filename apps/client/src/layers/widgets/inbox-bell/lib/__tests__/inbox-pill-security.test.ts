import { describe, expect, it } from 'vitest';
import { resolvePill } from '../inbox-pill';

/** Every count at zero, with `overrides` on top. */
function counts(overrides: Partial<Parameters<typeof resolvePill>[0]>) {
  return {
    waitingCount: 0,
    approvalCount: 0,
    scheduleCount: 0,
    askCount: 0,
    extensionCount: 0,
    decisionCount: 0,
    pausedCount: 0,
    settlingCount: 0,
    unreadable: false,
    unreadCount: 0,
    ...overrides,
  };
}

describe('the Inbox pill with security fixes waiting (DOR-3069)', () => {
  it('says what waits when only security fixes do', () => {
    expect(resolvePill(counts({ waitingCount: 1, securityCount: 1 })).label).toBe(
      '1 security fix is ready to install. Open to review it.'
    );
    expect(resolvePill(counts({ waitingCount: 2, securityCount: 2 })).label).toBe(
      '2 security fixes are ready to install. Open to review them.'
    );
  });

  it('adds them to the sentence for everything else', () => {
    const pill = resolvePill(counts({ waitingCount: 2, approvalCount: 1, securityCount: 1 }));

    expect(pill.count).toBe(2);
    expect(pill.label).toBe(
      '1 request needs your approval. Open to answer it. 1 security fix is ready too.'
    );
  });

  it('says a security fix and a waiting site together, never an empty list', () => {
    const pill = resolvePill(counts({ waitingCount: 2, securityCount: 1, browserHandoff: true }));

    expect(pill.label).toBe(
      '1 security fix is ready to install. A site wants a person to continue. Open to answer them.'
    );
  });
});
