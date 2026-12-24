/**
 * A card offers Always allow only for an action the Always allow write accepts (spec
 * `agent-permissions` D7): the permission catalog must hold the action, with an area of its own
 * that is not a floor area, and not one that asks every time. A marked turn's card for an action
 * with no area of its own, filed under the hold's area (a room post under Rooms), offers nothing.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  isAlwaysOffered,
  setSettableActionLookup,
  type SettableActionInfo,
} from '../always-offered.js';

const CATALOG: Record<string, SettableActionInfo> = {
  'rooms.post': { area: null },
  'rooms.archive': { area: 'rooms' },
  'operator.mesh_deny': { area: 'safety' },
  'mcp.add': { area: 'tools', alwaysAsks: true },
};

/** A card the gate filed under Rooms for this action, by an identified agent. */
const card = (capabilityId: string) => ({
  requestedByPath: '/agents/ana',
  area: 'rooms',
  authorityBindingDigest: null,
  detail: null,
  capabilityId,
  tier: 'act',
});

afterEach(() => setSettableActionLookup(undefined));

describe('Always allow on a card', () => {
  it('is not offered for an action with no area of its own, whatever area the card is filed under', () => {
    setSettableActionLookup((id) => CATALOG[id]);
    expect(isAlwaysOffered(card('rooms.post'))).toBe(false);
  });

  it('is offered for an action whose own area takes a setting', () => {
    setSettableActionLookup((id) => CATALOG[id]);
    expect(isAlwaysOffered(card('rooms.archive'))).toBe(true);
  });

  it('is not offered when the action’s own area is a floor area', () => {
    setSettableActionLookup((id) => CATALOG[id]);
    expect(isAlwaysOffered(card('operator.mesh_deny'))).toBe(false);
  });

  it('is not offered for an action that asks every time', () => {
    setSettableActionLookup((id) => CATALOG[id]);
    expect(isAlwaysOffered(card('mcp.add'))).toBe(false);
  });

  it('is not offered for an action the catalog does not hold', () => {
    setSettableActionLookup((id) => CATALOG[id]);
    expect(isAlwaysOffered(card('not.a.capability'))).toBe(false);
  });
});
