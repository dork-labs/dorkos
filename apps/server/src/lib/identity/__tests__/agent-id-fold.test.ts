/**
 * The server's agent id fold (DOR-5604): a ULID with a zero time part, the same
 * on one install and different on another.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { foldAgentId, installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { configureAgentIdFold, deriveFoldedAgentId } from '../agent-id-fold.js';

afterEach(() => installAgentIdFold(undefined));

describe('configureAgentIdFold', () => {
  it('folds into a ULID with a zero time part, the same on one install and different on another', () => {
    configureAgentIdFold('install-made-up-a');
    const folded = foldAgentId('support-bot')!;
    expect(folded).toMatch(AGENT_ID_PATTERN);
    expect(folded.startsWith('0000000000')).toBe(true);
    expect(foldAgentId('support-bot')).toBe(folded);
    expect(deriveFoldedAgentId('install-made-up-b', 'support-bot')).not.toBe(folded);
  });

  it('refuses an empty install id', () => {
    expect(() => configureAgentIdFold('')).toThrow(TypeError);
  });
});
