/**
 * Access rules read through the agent id fold (DOR-5604): a rule naming an
 * agent's old name matches its folded subject, and each rule pattern is
 * folded once while the fold's answers stand, not once per message.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installAgentIdFold, keepLiveOldNames } from '@dorkos/shared/agent-id-fold';
import { matchesThroughFold } from '../agent-subject-fold.js';

const NEW = '0000000000JQXYZF0DED000000';

afterEach(() => installAgentIdFold(undefined));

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
});
