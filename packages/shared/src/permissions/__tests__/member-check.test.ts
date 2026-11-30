/**
 * The member check (spec `member-checks` §4, V2 and V4): the two decided rows allow
 * every area and tier, the placeholder rows refuse, an agent is held to its owner's
 * level and a program to its key's, and a non-member passes on only in a private space.
 */
import { describe, expect, it } from 'vitest';
import type { CapabilityTier } from '../../capabilities.js';
import { PERMISSION_AREA_IDS } from '../permission-ids.js';
import {
  MEMBER_LEVEL_ROWS,
  MEMBER_LEVELS,
  mayMember,
  type Member,
  type MemberAction,
  type MemberLevel,
  type SpaceInCall,
} from '../member-check.js';

const TIERS: readonly CapabilityTier[] = ['observe', 'act', 'destructive'];
const PRIVATE: SpaceInCall = { private: true };
const TEAM: SpaceInCall = { ref: 'dork:space:example-team', private: false };

/** Every tier at every area, and at no area. */
const EVERY_ACTION: MemberAction[] = TIERS.flatMap((tier) =>
  [...PERMISSION_AREA_IDS, null].map((area) => ({ capabilityId: 'example.tool', tier, area }))
);

const ACTION: MemberAction = { capabilityId: 'example.tool', tier: 'act', area: 'rooms' };
const PLACEHOLDERS: MemberLevel[] = ['admin', 'member', 'guest'];

describe('mayMember', () => {
  it('V2: a person at Owner, a program at Owner and an agent of an Owner are allowed every area and tier', () => {
    // Purpose: fails if a decided row refuses any action, in either kind of space.
    const owners: Member[] = [
      { kind: 'person', level: 'owner' },
      { kind: 'person', level: 'owner', program: { keyId: 'key-1', ceiling: 'owner' } },
      { kind: 'agent', level: 'owner', ownerLevel: 'owner', agentId: 'agent-example' },
    ];
    for (const member of owners) {
      for (const space of [PRIVATE, TEAM]) {
        for (const action of EVERY_ACTION) {
          expect(mayMember(member, action, space)).toEqual({ allowed: true, level: 'owner' });
        }
      }
    }
  });

  it('V2: the placeholder rows exist, one per level below Owner, and refuse every action', () => {
    // Purpose: fails if a placeholder row allows anything, or a level has no row.
    expect(Object.keys(MEMBER_LEVEL_ROWS).sort()).toEqual([...MEMBER_LEVELS].sort());
    for (const level of PLACEHOLDERS) {
      for (const action of EVERY_ACTION) {
        expect(MEMBER_LEVEL_ROWS[level](action)).toBe(false);
      }
      expect(mayMember({ kind: 'person', level }, ACTION, PRIVATE)).toEqual({
        allowed: false,
        reason: 'level-refuses',
        level,
      });
    }
  });

  it('V4: an agent of an Owner held at Member by its owner is refused, and the refusal names the owner', () => {
    // Purpose: fails if an agent could act above its owner (M6) or the refusal hid why.
    expect(
      mayMember(
        { kind: 'agent', level: 'owner', ownerLevel: 'member', agentId: 'agent-example' },
        ACTION,
        TEAM
      )
    ).toEqual({ allowed: false, reason: 'level-refuses', level: 'member', boundedBy: 'owner' });
  });

  it('holds a program to its key ceiling, and names the key; a lower own level is not bounded', () => {
    // Purpose: fails if a key could act above its ceiling, or boundedBy blamed a bound
    // that did not lower the level.
    const program: Member = {
      kind: 'person',
      level: 'owner',
      program: { keyId: 'key-1', ceiling: 'guest' },
    };
    expect(mayMember(program, ACTION, PRIVATE)).toEqual({
      allowed: false,
      reason: 'level-refuses',
      level: 'guest',
      boundedBy: 'key',
    });
    expect(
      mayMember(
        { kind: 'agent', level: 'guest', ownerLevel: 'owner', agentId: 'agent-example' },
        ACTION,
        TEAM
      )
    ).toEqual({ allowed: false, reason: 'level-refuses', level: 'guest' });
  });

  it('refuses, and never throws on, a level that is not one of the four, wherever it sits', () => {
    // Purpose: fails if stored data holding an unknown level, a different case or a name
    // an object inherits could be allowed or ranked above Owner, or could crash the check.
    const odd = [
      'constructor',
      '__proto__',
      'toString',
      'Owner',
      'bogus',
      '',
    ] as unknown as MemberLevel[];
    const members: Member[] = odd.flatMap((bad) => [
      { kind: 'person', level: bad },
      { kind: 'agent', level: bad, ownerLevel: 'owner', agentId: 'agent-example' },
      { kind: 'agent', level: 'owner', ownerLevel: bad, agentId: 'agent-example' },
      { kind: 'person', level: 'owner', program: { keyId: 'key-1', ceiling: bad } },
    ]);
    const malformed = [
      { kind: 'robot', level: 'owner' },
      null,
      { level: 'owner' },
      { kind: 'person', level: 'owner', program: null },
      { kind: 'person', level: 'owner', program: 'key-1' },
    ] as unknown as Member[];
    for (const member of [...members, ...malformed]) {
      for (const space of [PRIVATE, TEAM]) {
        expect(mayMember(member, ACTION, space)).toEqual({
          allowed: false,
          reason: 'level-refuses',
        });
      }
    }
  });

  it('passes a non-member on as outside in a private space, and refuses it in any other', () => {
    // Purpose: fails if the gate refused someone in a private space, or let a non-member
    // into a team space.
    expect(mayMember('not-a-member', ACTION, PRIVATE)).toEqual({ allowed: true, level: 'outside' });
    expect(mayMember('not-a-member', ACTION, TEAM)).toEqual({
      allowed: false,
      reason: 'not-a-member',
    });
  });
});
