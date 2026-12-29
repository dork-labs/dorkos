/**
 * The refusal table over the wire (spec `space-computer-contract` §5.3, W12):
 * every hub-owned id is filed exactly once, each row answers as the signed
 * table says on both kinds of computer (G11, G17, G18, G19 by rule), and a
 * hub-owned id nobody filed is refused.
 */
import { describe, expect, it } from 'vitest';
import { HUB_ACCOUNT_READS, HUB_OWNED_ACTIONS } from '@dorkos/shared/hub-owned-actions';
import { HELD_IN_A_MARKED_TURN } from '../../marked-turn-holds.js';
import {
  WIRE_BUCKET_1,
  WIRE_BUCKET_2,
  WIRE_BUCKET_3,
  WIRE_UNBUCKETED,
  handComputerRecordRule,
  wireRuleOf,
} from '../wire-table.js';
import { writesComputerRecord } from '../../../../space-computers/record-writes.js';

// As startup does: the computer record's own rule for row 1.
handComputerRecordRule(writesComputerRecord);

const OWNER = { ownerLinked: true };
const OTHER = { ownerLinked: false };

/** An action by id, at a tier. */
const act = (id: string, tier: 'observe' | 'act' | 'destructive' = 'act') => ({
  id,
  title: id,
  tier,
});

describe('the wire table', () => {
  it('files every hub-owned id exactly once', () => {
    const homes = [WIRE_BUCKET_1, WIRE_BUCKET_2, WIRE_BUCKET_3, WIRE_UNBUCKETED];
    for (const id of HUB_OWNED_ACTIONS.keys()) {
      const filed = homes.filter((home) => home.has(id)).length;
      // Buckets 2 and 3 win over the hold list (Security, Q2); otherwise the hold list files it.
      const stricter = WIRE_BUCKET_2.has(id) || WIRE_BUCKET_3.has(id);
      const onHoldList = HELD_IN_A_MARKED_TURN.has(id) && !stricter;
      expect({ id, filed: filed + (onHoldList ? 1 : 0) }).toEqual({ id, filed: 1 });
    }
    for (const home of homes) {
      for (const id of home) expect(HUB_OWNED_ACTIONS.has(id)).toBe(true);
    }
    expect([WIRE_BUCKET_1.size, WIRE_BUCKET_2.size, WIRE_BUCKET_3.size]).toEqual([18, 10, 11]);
  });

  it.each([
    // [id, tier, owner-linked rule, someone-else rule]
    ['space-computers.rename', 'act', 'refused', 'refused'],
    ['agent_computers.unlink', 'act', 'refused', 'refused'],
    ['mcp.test', 'act', 'refused', 'refused'],
    ['permissions.change', 'act', 'refused', 'refused'],
    ['create_extension', 'act', 'refused', 'refused'],
    ['create_agent', 'act', 'always-card', 'refused'],
    ['relay_enable_adapter', 'act', 'always-card', 'refused'],
    ['operator.update_agent_execution', 'act', 'always-card', 'refused'],
    ['mesh.register_agent', 'act', 'refused', 'refused'],
    ['mesh.update_agent', 'act', 'refused', 'refused'],
    ['tasks_create', 'act', 'as-local', 'refused'],
    ['permissions.request_access', 'act', 'as-local', 'refused'],
    ['mesh_discover', 'act', 'refused', 'refused'],
    ['diff.revert', 'act', 'refused', 'refused'],
    ['mcp.add', 'act', 'as-local', 'refused'],
    ['connectors.execute_write', 'act', 'as-local', 'refused'],
    ['agent.pause', 'act', 'as-local', 'refused'],
    ['agent.resume', 'act', 'as-local', 'refused'],
    ['page.publish', 'act', 'as-local', 'refused'],
    ['page.share_link', 'act', 'as-local', 'refused'],
    ['config.update', 'act', 'as-local', 'refused'],
    ['connectors.narrow_agent_access', 'act', 'refused', 'refused'],
    ['rooms.halt', 'act', 'refused', 'refused'],
    ['rooms.halt_agent', 'act', 'refused', 'refused'],
    ['relay.claim_chat', 'act', 'refused', 'refused'],
    ['rooms.merge_work', 'act', 'refused', 'refused'],
    ['rooms.start_files', 'act', 'refused', 'refused'],
    ['workspaces.read_ports', 'observe', 'refused', 'refused'],
    ['cloud.usage', 'observe', 'as-local', 'refused'],
    ['cloud.assign_seat', 'act', 'refused', 'refused'],
    ['space-computers.list', 'observe', 'as-local', 'as-local'],
    ['agents.place_on', 'act', 'refused', 'refused'],
    ['agent.send', 'act', 'as-local', 'refused'],
    ['runs.halt', 'act', 'as-local', 'refused'],
    ['mcp.signin', 'destructive', 'as-local', 'refused'],
    ['tasks_delete', 'destructive', 'as-local', 'refused'],
    ['some.destructive_thing', 'destructive', 'always-card', 'always-card'],
    ['some.read', 'observe', 'as-local', 'as-local'],
  ] as const)('%s: %s on an owner-linked computer, %s elsewhere', (id, tier, owner, other) => {
    expect(wireRuleOf(act(id, tier), OWNER).kind).toBe(owner);
    expect(wireRuleOf(act(id, tier), OTHER).kind).toBe(other);
  });

  it('stands a card for a call on the hold list that is not hub-owned', () => {
    const held = 'made_up.held';
    const holds = HELD_IN_A_MARKED_TURN as Set<string>;
    holds.add(held);
    try {
      expect(wireRuleOf(act(held), OWNER).kind).toBe('as-local');
      expect(wireRuleOf(act(held), OTHER).kind).toBe('always-card');
    } finally {
      holds.delete(held);
    }
  });

  it('refuses a hub-owned id no bucket names, on both kinds of computer', () => {
    const added = 'brand_new_hub_action';
    const owned = HUB_OWNED_ACTIONS as Map<string, string>;
    owned.set(added, 'agents');
    try {
      expect(wireRuleOf(act(added), OWNER).kind).toBe('refused');
      expect(wireRuleOf(act(added), OTHER).kind).toBe('refused');
    } finally {
      owned.delete(added);
    }
  });

  it('refuses every hub-owned id and account read on a computer someone else linked', () => {
    for (const id of [...HUB_OWNED_ACTIONS.keys(), ...HUB_ACCOUNT_READS]) {
      expect({ id, kind: wireRuleOf(act(id), OTHER).kind }).toEqual({ id, kind: 'refused' });
    }
  });
});
