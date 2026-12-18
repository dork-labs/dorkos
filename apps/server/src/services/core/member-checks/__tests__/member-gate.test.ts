/**
 * The member gate and memberMay (spec `member-checks` §7.1, §7.2, §8.5): the gate asks
 * the directory once and the predicate once per area, refuses with one sentence and
 * one audit line, and hands on the member or `outside`; memberMay applies each site's
 * caller rule, the predicate and the person check; the table holds every site once.
 *
 * A fixture directory answers levels a Mac never has, only to show the gate refuses.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Member, SpaceInCall } from '@dorkos/shared/permissions';
import {
  NOT_ALLOWED_IN_SPACE,
  capabilityCaller,
  memberGate,
  memberMay,
  type GatedAction,
  type MemberGateRefusalLine,
  type MemberMayContext,
} from '../member-gate.js';
import type { MemberCaller, MemberDirectory } from '../member-directory.js';
import { createPrivateSpaceDirectory } from '../private-space-directory.js';
import { NAMED_ACTIONS, type NamedActionName } from '../named-actions.js';

const PRIVATE: SpaceInCall = { private: true };
const TEAM: SpaceInCall = { private: false, ref: 'dork:space:example' };
const OWNER: Member = { kind: 'person', level: 'owner' };
const MEMBER_PERSON: Member = { kind: 'person', level: 'member' };
const OWNER_AGENT: Member = { kind: 'agent', level: 'owner', ownerLevel: 'owner', agentId: null };
const NOBODY: MemberCaller = {
  door: 'capability',
  named: 'capability',
  agentTokenPresented: false,
};

/** A directory that answers one member (or none) for every caller, counting its asks. */
function fixedDirectory(member: Member | null, login = false) {
  const asked: string[] = [];
  const directory: MemberDirectory = {
    memberOf: (_caller, _space, access) => {
      asked.push(access);
      return member ?? { notAMember: true };
    },
    ownerAccountOf: () => null,
    hasOwnerAccount: () => true,
    loginOn: () => login,
    resolveMember: () => ({
      notAMember: true,
      refusal: 'UNIDENTIFIED_CALLER',
      reason: 'named-nobody',
    }),
  };
  return { directory, asked };
}

const ACT: GatedAction = { id: 'example.act', tier: 'act', area: 'rooms' };

describe('the member gate', () => {
  it('V8 (unit): refuses a member the predicate refuses, with the sentence and one audit line', () => {
    // Purpose: fails if a refused caller learned more than the sentence, or no line was written.
    const { directory, asked } = fixedDirectory(MEMBER_PERSON);
    const lines: MemberGateRefusalLine[] = [];
    const answer = memberGate(ACT, {}, NOBODY, TEAM, (line) => lines.push(line), directory);
    expect(answer).toEqual({ allowed: false, refusal: NOT_ALLOWED_IN_SPACE });
    expect(NOT_ALLOWED_IN_SPACE.error).toBe(
      "Your level in this space doesn't allow that. Ask an owner of this space."
    );
    expect(asked).toEqual(['write']);
    expect(lines).toEqual([
      {
        action: 'example.act',
        operation: 'execute',
        outcome: 'refused',
        target: { type: 'capability', id: 'example.act' },
        error: 'NOT_ALLOWED_IN_SPACE',
        reason: 'level-refuses',
        summary: 'Refused example.act in dork:space:example: tier act, areas rooms',
      },
    ]);
  });

  it('checks every area the call touches, and an unreadable input counts as Permissions', () => {
    // Purpose: fails if an area named by the input escaped the gate, or a throw narrowed it.
    const { directory } = fixedDirectory(MEMBER_PERSON);
    const lines: MemberGateRefusalLine[] = [];
    const record = (line: MemberGateRefusalLine) => lines.push(line);
    const seen: unknown[] = [];
    const patch: GatedAction = {
      id: 'example.patch',
      tier: 'act',
      area: 'settings',
      areasForInput: (input) => (seen.push(input), ['safety', 'settings']),
    };
    memberGate(patch, { key: 'value' }, NOBODY, TEAM, record, directory);
    expect(seen).toEqual([{ key: 'value' }]);
    const broken: GatedAction = {
      ...patch,
      areasForInput: () => {
        throw new Error('unreadable');
      },
    };
    memberGate(broken, {}, NOBODY, TEAM, record, directory);
    memberGate(
      { id: 'example.read', tier: 'observe', area: null },
      {},
      NOBODY,
      TEAM,
      record,
      directory
    );
    expect(lines.map((line) => line.summary)).toEqual([
      'Refused example.patch in dork:space:example: tier act, areas settings, safety',
      'Refused example.patch in dork:space:example: tier act, areas settings, permissions',
      'Refused example.read in dork:space:example: tier observe, areas no area',
    ]);
  });

  it('hands on the member it allowed, or outside for a non-member in a private space', () => {
    // Purpose: fails if a handler could be handed a member the directory did not answer.
    const record = () => {
      throw new Error('an allowed call writes no refusal line');
    };
    const owner = fixedDirectory(OWNER).directory;
    expect(memberGate(ACT, {}, NOBODY, TEAM, record, owner)).toEqual({
      allowed: true,
      member: OWNER,
    });
    const none = fixedDirectory(null).directory;
    expect(memberGate(ACT, {}, NOBODY, PRIVATE, record, none)).toEqual({
      allowed: true,
      member: 'outside',
    });
    const observe = fixedDirectory(OWNER);
    memberGate({ ...ACT, tier: 'observe' }, {}, NOBODY, PRIVATE, record, observe.directory);
    memberGate({ ...ACT, tier: 'destructive' }, {}, NOBODY, PRIVATE, record, observe.directory);
    expect(observe.asked).toEqual(['read', 'write']);
  });

  it('builds the capability caller from the context alone; an inactive identity is unverified', () => {
    // Purpose: fails if the gate's caller differed from the rooms' for the same context.
    const identity = { agentPath: '/agents/example', displayName: 'Example' };
    expect(capabilityCaller({ identity, sessionId: 'session-1', userId: 'account-1' })).toEqual({
      door: 'capability',
      named: 'capability',
      agent: { agentId: null, roomsHandle: identity },
      agentTokenPresented: true,
      chatSessionId: 'session-1',
      account: { userId: 'account-1', browserSession: false },
    });
    expect(capabilityCaller({ identity: { ...identity, inactive: 'revoked' } })).toEqual({
      door: 'capability',
      named: 'capability',
      agentTokenPresented: true,
    });
    expect(capabilityCaller({ agentIdentityPresented: true })).toEqual({
      door: 'capability',
      named: 'capability',
      agentTokenPresented: true,
    });
    expect(capabilityCaller({})).toEqual(NOBODY);
  });
});

describe('memberMay', () => {
  const ask = (name: NamedActionName, context: Partial<MemberMayContext>, login = false): boolean =>
    memberMay({ space: PRIVATE, ...context }, name, fixedDirectory(null, login).directory);

  it('ladder: the Owner member may; outside, an agent where a person is needed, or no member may not', () => {
    // Purpose: fails if a moved owner check let anyone but the owner through, or refused the owner.
    expect(ask('rooms.seat_agents', { member: OWNER })).toBe(true);
    expect(ask('rooms.seat_agents', { member: 'outside' })).toBe(false);
    expect(ask('rooms.seat_agents', { member: OWNER_AGENT })).toBe(false);
    expect(ask('rooms.seat_agents', {})).toBe(false);
    expect(ask('rooms.seat_agents', { member: MEMBER_PERSON, space: TEAM })).toBe(false);
  });

  it('account: no signed-in account passes as today; a signed-in one must be the Owner member', () => {
    // Purpose: fails if the work queue's owner-only actions changed for either kind of caller.
    expect(ask('work_queue.owner_action', { member: 'outside' })).toBe(true);
    expect(ask('work_queue.owner_action', { member: OWNER, userId: 'account-1' })).toBe(true);
    expect(ask('work_queue.owner_action', { member: 'outside', userId: 'account-2' })).toBe(false);
    // Not a person action: the owner's agent with an account passes.
    expect(ask('work_queue.owner_action', { member: OWNER_AGENT, userId: 'account-1' })).toBe(true);
  });

  it("in person: only today's accountOwner fact, never an agent", () => {
    // Purpose: fails if a promise's source chat showed to anyone but the owner in person.
    const inPerson = { member: OWNER, request: { accountOwner: true } };
    expect(ask('todos.see_promise_source', inPerson)).toBe(true);
    expect(ask('todos.see_promise_source', { member: OWNER })).toBe(false);
    expect(ask('todos.see_promise_source', { ...inPerson, identity: { agentPath: '/a' } })).toBe(
      false
    );
    expect(ask('todos.see_promise_source', { ...inPerson, member: 'outside' })).toBe(false);
  });

  it('receipts: an account must be the Owner member; with none, login off sees all', () => {
    // Purpose: fails if the receipts' scope changed with login off or on, or a signed-in
    // account that is not the Owner member saw every receipt because login was off.
    expect(ask('relay.see_all_receipts', { member: 'outside' }, false)).toBe(true);
    expect(ask('relay.see_all_receipts', { member: 'outside', userId: 'account-2' }, false)).toBe(
      false
    );
    expect(ask('relay.see_all_receipts', { member: OWNER, userId: 'account-1' }, false)).toBe(true);
    expect(ask('relay.see_all_receipts', { member: OWNER, userId: 'account-1' }, true)).toBe(true);
    expect(ask('relay.see_all_receipts', { member: OWNER }, true)).toBe(false);
    expect(ask('relay.see_all_receipts', { member: 'outside', userId: 'account-2' }, true)).toBe(
      false
    );
  });

  it('reads login from the private-space directory itself, failing closed', () => {
    // Purpose: fails if memberMay's login fact could come from anywhere but the directory.
    const directory = createPrivateSpaceDirectory({
      ownerAccountId: () => 'account-1',
      ownerExists: () => true,
      loginOn: () => {
        throw new Error('unreadable');
      },
    });
    expect(
      memberMay({ space: PRIVATE, member: 'outside' }, 'relay.see_all_receipts', directory)
    ).toBe(false);
  });
});

/** A site's file (`at` is `file:line`, relative to `apps/server/src`). */
const serverFile = (at: string) => new URL(`../../../../${at.split(':')[0]}`, import.meta.url);

describe('the named-action table (§8.5)', () => {
  it('lists, per file, as many rooms.see_error_detail sites as the file makes checks for it', () => {
    // Purpose: fails if a listed site's check was removed, or a site is listed that no call
    // backs. Every kind counts, so G7's and G8b's swaps of an owner check for the named action
    // (`memberMay`, and a viewer's `may`) keep it.
    const action = 'rooms.see_error_detail';
    const listed = new Map<string, number>();
    for (const row of NAMED_ACTIONS.filter((r) => r.name === action)) {
      for (const site of row.sites.filter((s) => s.role === 'check')) {
        const file = site.at.split(':')[0]!;
        listed.set(file, (listed.get(file) ?? 0) + (site.checks ?? 1));
      }
    }
    const calls = new RegExp(
      `\\b(?:isOwnerCaller|isInstallOwner)\\(|\\bmemberMay(?:AtRoute)?\\([^)]*'${action}'|\\.may\\('${action}'\\)`,
      'g'
    );
    for (const [file, n] of listed) {
      const found = readFileSync(serverFile(file), 'utf8').match(calls)?.length ?? 0;
      expect(found, file).toBe(n);
    }
  });

  it('holds all 51 sites once each, and each name agrees on its area, tier, person and rule', () => {
    // Purpose: fails if a site were dropped, listed twice, or one name asked at two levels.
    const sites = NAMED_ACTIONS.flatMap((row) => row.sites);
    const count = sites.reduce((sum, site) => sum + (site.checks ?? 1), 0);
    expect(count).toBe(51);
    // Each site's file exists; its line moves as the G steps land, so only the file is held.
    for (const { at } of sites) expect(existsSync(serverFile(at)), at).toBe(true);
    expect(new Set(sites.map((site) => site.at)).size).toBe(sites.length);
    const byName = new Map<string, string>();
    for (const row of NAMED_ACTIONS) {
      const shape = JSON.stringify([row.area, row.tier, row.person, row.rule]);
      expect(byName.get(row.name) ?? shape, row.name).toBe(shape);
      byName.set(row.name, shape);
    }
    expect(NAMED_ACTIONS).toHaveLength(30);
  });
});
