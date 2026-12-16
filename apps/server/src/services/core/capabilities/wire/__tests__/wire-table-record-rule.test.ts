/**
 * Row 1's rule over the wire (spec `space-computer-contract` §5.3, W12): the
 * computer record's own rule, handed in once by startup. Before it is handed
 * in, every action that is not a read is refused; once it is, nothing can swap
 * it. Its own file, so the table starts with no rule.
 */
import { describe, expect, it } from 'vitest';
import { handComputerRecordRule, wireRuleOf } from '../wire-table.js';
import { writesComputerRecord } from '../../../../space-computers/record-writes.js';

const OWNER = { ownerLinked: true };
const act = (id: string, tier: 'observe' | 'act' | 'destructive') => ({ id, title: id, tier });

describe('the computer record rule over the wire', () => {
  it('refuses every action that is not a read until startup hands the rule in', () => {
    for (const id of ['tasks_create', 'mcp.add', 'some.anything', 'space-computers.rename']) {
      for (const tier of ['act', 'destructive'] as const) {
        expect({ id, tier, rule: wireRuleOf(act(id, tier), OWNER) }).toEqual({
          id,
          tier,
          rule: { kind: 'refused', message: expect.stringContaining('still starting') },
        });
      }
    }
    expect(wireRuleOf(act('some.read', 'observe'), OWNER)).toEqual({ kind: 'as-local' });
  });

  it('takes the rule once, and refuses to swap it', () => {
    handComputerRecordRule(writesComputerRecord);
    // Startup again, as in a test that starts twice: the same rule changes nothing.
    expect(() => handComputerRecordRule(writesComputerRecord)).not.toThrow();
    expect(() => handComputerRecordRule(() => false)).toThrow(/already set/);
    // The handed-in rule decides row 1, and only row 1.
    expect(wireRuleOf(act('agent_computers.unlink', 'act'), OWNER).kind).toBe('refused');
    expect(wireRuleOf(act('tasks_create', 'act'), OWNER).kind).toBe('as-local');
  });
});
