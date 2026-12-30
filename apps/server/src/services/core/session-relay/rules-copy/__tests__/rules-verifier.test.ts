/**
 * @vitest-environment node
 *
 * The agent computer's check of a signed rules copy (spec
 * `space-computer-contract` §5.6, W10, proof G1): one row per refusal, each
 * failing only its own check, and the checks in their order.
 */
import { describe, expect, it } from 'vitest';
import {
  verifyRulesCopy,
  type RulesCheckContext,
  type RulesCopyRefusal,
} from '../rules-verifier.js';
import { COMPUTER, RUN, copyOf, homeKey, signed } from './rules-fixture.js';

const home = homeKey();
const other = homeKey();

/** A context every good copy passes. */
function context(over: Partial<RulesCheckContext> = {}): RulesCheckContext {
  return {
    hubKey: home.raw,
    computerId: COMPUTER,
    agentSynced: () => true,
    standing: () => 'pending',
    held: () => null,
    arrivedAt: 1_000,
    now: 1_000,
    ...over,
  };
}

const good = signed(home.privateKey, copyOf({ version: 3 }));
const relayBytes = new TextEncoder().encode('dorkos-session-relay/v1\n{"type":"welcome"}');

const rows: [RulesCopyRefusal, string, ReturnType<typeof signed>, Partial<RulesCheckContext>][] = [
  ['label', 'a relay transcript the home key signed', signed(home.privateKey, relayBytes), {}],
  ['signature', 'a copy signed by another key', signed(other.privateKey, copyOf()), {}],
  [
    'copy',
    'signed bytes that are not canonical',
    signed(home.privateKey, new TextEncoder().encode('dorkos-agent-rules/v1\n{ "version": 1 }')),
    {},
  ],
  [
    'copy',
    'signed bytes whose rules name no level',
    signed(
      home.privateKey,
      new TextEncoder().encode(
        good.copy.replace('"level":{"asks":"never","reach":"everything"}', '"level":null')
      )
    ),
    {},
  ],
  ['copy', 'a frame naming another run', { ...good, runId: '01KJXYKJYW4N8QGQ5W4GB6YR02' }, {}],
  [
    'computer',
    'a copy for another computer',
    signed(home.privateKey, copyOf({ computerId: 'cmp-badger' })),
    {},
  ],
  ['agent', 'an agent never synced here', good, { agentSynced: () => false }],
  ['run_ended', 'a run that ended', good, { standing: () => 'ended' }],
  ['pending_full', 'a new run with 64 waiting', good, { standing: () => 'full' }],
  ['version', 'a lower version', good, { held: () => ({ version: 4, text: 'x' }) }],
  [
    'version',
    'the same version with other rules',
    good,
    { held: () => ({ version: 3, text: 'x' }) },
  ],
  ['expired', 'a copy whose life ran out since it arrived', good, { now: 1_000 + 60_000 }],
];

describe('verifyRulesCopy', () => {
  it.each(rows)('refuses %s: %s', (refusal, _what, copy, over) => {
    expect(verifyRulesCopy(copy, context(over))).toEqual({ ok: false, refusal });
  });

  it('takes a good copy, and the same copy again at its version', () => {
    expect(verifyRulesCopy(good, context())).toMatchObject({ ok: true, copy: { version: 3 } });
    const again = context({ held: () => ({ version: 3, text: good.copy }), now: 60_999 });
    expect(verifyRulesCopy(good, again).ok).toBe(true);
  });

  it('checks in order: the signature before the computer, the agent before the run', () => {
    const foreign = signed(other.privateKey, copyOf({ computerId: 'cmp-badger' }));
    expect(verifyRulesCopy(foreign, context())).toEqual({ ok: false, refusal: 'signature' });
    const both = context({ agentSynced: () => false, standing: () => 'ended' });
    expect(verifyRulesCopy(good, both)).toEqual({ ok: false, refusal: 'agent' });
    expect(good.runId).toBe(RUN);
  });
});
