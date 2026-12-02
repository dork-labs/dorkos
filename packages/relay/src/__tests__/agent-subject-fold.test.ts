/**
 * Access rules read through the agent id fold (DOR-5604): a rule naming an
 * agent's old name matches its folded subject, and each rule pattern is
 * folded once while the fold's answers stand, not once per message.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installAgentIdFold,
  installRecordedFolds,
  keepLiveOldNames,
} from '@dorkos/shared/agent-id-fold';
import { matchesThroughFold } from '../agent-subject-fold.js';

const NEW = '0000000000JQXYZF0DED000000';

afterEach(() => {
  installAgentIdFold(undefined);
  installRecordedFolds([]);
});

describe('matchesThroughFold', () => {
  it('matches an old name through the fold, hashing each pattern once', () => {
    const fold = vi.fn(() => NEW);
    installAgentIdFold(fold);

    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support')).toBe(true);
    const first = fold.mock.calls.length;
    for (let i = 0; i < 3; i++) {
      expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support')).toBe(true);
    }
    expect(fold).toHaveBeenCalledTimes(first);
  });

  it('asks the fold again once its answers change', () => {
    installAgentIdFold(() => NEW);
    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support')).toBe(true);

    // The old name is still an agent's own id: the rule is that agent's.
    keepLiveOldNames(['support']);
    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support')).toBe(false);
  });

  it('reads a recorded fold with no install id, and lets only a trusted one carry an allow (DOR-5632)', () => {
    installRecordedFolds([{ oldId: 'support', newId: NEW, trusted: false }]);

    // A deny still binds the agent under its new id.
    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support')).toBe(true);
    // An allow is a grant: a pair nothing checked does not carry it (P3).
    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support', true)).toBe(false);
    installRecordedFolds([{ oldId: 'support', newId: NEW, trusted: true }]);
    expect(matchesThroughFold(`relay.agent.ns.${NEW}`, 'relay.agent.ns.support', true)).toBe(true);
  });
});
