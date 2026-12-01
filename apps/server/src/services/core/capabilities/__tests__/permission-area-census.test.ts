/**
 * The permission-area census (spec `agent-permissions` D2): every action an
 * agent can reach, every registry capability, either declares the area a person
 * switches it with, or says in writing why it has none.
 *
 * Walks the WHOLE docs registry (every domain, composed unconditionally), so an
 * action added anywhere is counted the day it lands. Which area each action is
 * in is pinned by id in `capability-pin-census.json`: an action that silently
 * lost its area would move from "what the person set for that area" to
 * "reachable by every agent", and that census turns red.
 *
 * Flag-gated domains are counted too: the census turns their flags on, so a tool hidden behind
 * one cannot land without an area and ship that way when the flag flips (DOR-3953).
 */
import { gateViewOf } from '../declarations/gate-action.js';
import { afterAll, describe, it, expect } from 'vitest';
import { env } from '../../../../env.js';
import { PERMISSION_AREA_IDS, isFloorArea } from '@dorkos/shared/permissions';

import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { serializeCapability } from '../registry.js';

/** One action as the census reads it, from either source. */
interface CensusEntry {
  id: string;
  tier: string;
  area: string | null;
  areaNote?: string;
  approvalDisplayFields?: readonly string[];
}

/** Every agent-reachable action, from both sources. */
function everyAction(): CensusEntry[] {
  const registry = composeCapabilityRegistryForDocs();
  const capabilities: CensusEntry[] = registry.capabilities.map((cap) => ({
    id: gateViewOf(cap).id,
    tier: cap.tier,
    area: cap.area,
    ...(cap.areaNote !== undefined ? { areaNote: cap.areaNote } : {}),
    ...(cap.approvalDisplayFields ? { approvalDisplayFields: cap.approvalDisplayFields } : {}),
  }));
  return capabilities;
}

/** Flag-gated domains on, before `everyAction()` composes the registry at collection time. */
const flags = env as { DORKOS_TODOS_ENABLED: boolean };
const AMBIENT_TODOS = flags.DORKOS_TODOS_ENABLED;
flags.DORKOS_TODOS_ENABLED = true;

describe('permission-area census', () => {
  const actions = everyAction();

  afterAll(() => {
    flags.DORKOS_TODOS_ENABLED = AMBIENT_TODOS;
  });

  it('counts a real population, so the rows below are not vacuous', () => {
    expect(actions.length).toBeGreaterThan(100);
  });

  it('gives every action an area, or a written reason it has none', () => {
    const unexplained = actions
      .filter((a) => a.area === null && (!a.areaNote || a.areaNote.trim() === ''))
      .map((a) => a.id);
    expect(unexplained).toEqual([]);
  });

  /**
   * A person's own to-do doors (`http.audience: 'person'`): no agent can call them, so no
   * agent's To-dos setting is theirs to decide (DOR-4978).
   */
  const PERSON_ONLY_DOORS = new Set([
    'todos.add_promise_for_agent',
    'todos.add_as_person',
    'todos.change_as_person',
    'todos.change_promise',
    'todos.confirm_promise',
  ]);

  it('puts every to-do tool in the To-dos area, so a new one cannot land outside it', () => {
    const outside = actions
      .filter((a) => /^todo/.test(a.id) && a.area !== 'todos' && !PERSON_ONLY_DOORS.has(a.id))
      .map((a) => `${a.id} -> ${a.area}`);
    expect(outside).toEqual([]);
  });

  it('names only known areas', () => {
    const unknown = actions
      .filter(
        (a) => a.area !== null && !(PERMISSION_AREA_IDS as readonly string[]).includes(a.area)
      )
      .map((a) => `${a.id} -> ${a.area}`);
    expect(unknown).toEqual([]);
  });

  it('gives every action in a floor area card fields', () => {
    const bare = actions
      .filter((a) => a.area !== null && isFloorArea(a.area) && !a.approvalDisplayFields?.length)
      .map((a) => a.id);
    expect(bare).toEqual([]);
  });

  it('gives every non-read action with an area card fields, since Ask raises a card', () => {
    // Declared, and non-empty unless the action takes no arguments at all
    // (`relay_reload_adapters`): the tool table's own pin checks that side.
    const bare = actions
      .filter((a) => a.area !== null && a.tier !== 'observe' && !a.approvalDisplayFields)
      .map((a) => a.id);
    expect(bare).toEqual([]);
  });

  it('leaves no action on a placeholder note from an earlier phase', () => {
    const placeholders = actions
      .filter((a) => a.areaNote !== undefined && /phase/i.test(a.areaNote))
      .map((a) => `${a.id}: ${a.areaNote}`);
    expect(placeholders).toEqual([]);
  });

  it('never leaves an observe action as the only member of an area', () => {
    const byArea = new Map<string, CensusEntry[]>();
    for (const a of actions) {
      if (a.area === null) continue;
      byArea.set(a.area, [...(byArea.get(a.area) ?? []), a]);
    }
    const readOnlyAreas = [...byArea.entries()]
      .filter(([, members]) => members.every((m) => m.tier === 'observe'))
      .map(([area]) => area);
    expect(readOnlyAreas).toEqual([]);
  });

  it('puts the area on the serialized catalog entry', () => {
    const create = composeCapabilityRegistryForDocs().get('rooms.create');
    expect(create).toBeDefined();
    expect(serializeCapability(create!).area).toBe('rooms');
  });

  it('gives every static area something to switch, Reach & secrets by input', () => {
    for (const area of PERMISSION_AREA_IDS) {
      if (area === 'reach') continue;
      // Extension tools are switched by what running extensions contribute
      // (DOR-2685); the docs registry composes none, so it is empty here.
      if (area === 'extensions') continue;
      expect(
        actions.some((a) => a.area === area),
        area
      ).toBe(true);
    }
    // Reach & secrets has no static member: a config patch touching the tunnel
    // is asked about there. Without this, its row would switch nothing at all.
    const configPatch = composeCapabilityRegistryForDocs().get('operator.config_patch');
    expect(configPatch?.areasForInput?.({ patch: { tunnel: { enabled: true } } })).toEqual([
      'reach',
    ]);
  });
});
