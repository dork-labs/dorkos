/**
 * The A2A wire carries ULIDs only (DOR-5604): an old agent name a local door
 * would fold finds no agent here.
 */
import { describe, expect, it } from 'vitest';
import { wireAgent } from '../wire-agent.js';

/** A registry that, like the local door, finds an agent by any name. */
const folding = { get: (id: string) => ({ id: '01JQXYZAGENTBACKEND0000000', asked: id }) };

describe('wireAgent', () => {
  it('refuses a name that is not a ULID, even where a local door would fold it', () => {
    expect(wireAgent(folding, 'support-bot')).toBeUndefined();
  });

  it('finds the agent a ULID names', () => {
    expect(wireAgent(folding, '01JQXYZAGENTBACKEND0000000')).toMatchObject({
      asked: '01JQXYZAGENTBACKEND0000000',
    });
  });
});
