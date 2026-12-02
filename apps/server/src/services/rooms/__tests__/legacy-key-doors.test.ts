/**
 * The seeded legacy MCP key at the capability door (DOR-5597): the room capabilities refuse
 * it, though it is on the owner's account, and a door off the rule's closed list (the member
 * gate in front of every capability, `/mcp`'s tools included) reads it as its account, as
 * before, until DOR-5614 widens the list. A real API key on the owner's account keeps its
 * answer at both.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import { capabilityCaller } from '../../core/member-checks/member-gate.js';
import {
  memberDirectory,
  setMemberDirectory,
  type MemberDirectory,
} from '../../core/member-checks/member-directory.js';
import { createPrivateSpaceDirectory } from '../../core/member-checks/index.js';
import '../../../__tests__/wire-member-directory.js';
import { callerAuthor } from '../service/room-caller-author.js';
import type { RoomService } from '../room-service.js';

const OWNER = 'account-owner';
const rooms = {
  authorRegistry: { bindOwner: () => ({ id: 'owner-author' }), human: () => ({ id: 'someone' }) },
} as unknown as RoomService;

let before: MemberDirectory;
beforeAll(() => {
  before = memberDirectory();
  setMemberDirectory(
    createPrivateSpaceDirectory({
      ownerAccountId: () => OWNER,
      ownerExists: () => true,
      loginOn: () => true,
    })
  );
});
afterAll(() => setMemberDirectory(before));

describe('the seeded legacy MCP key at the capability door', () => {
  const legacy: CapabilityHandlerContext = { userId: OWNER, legacyMcpKey: true };
  const realKey: CapabilityHandlerContext = { userId: OWNER };

  it('is refused by the room capabilities, in words that name no credential', () => {
    expect(() => callerAuthor(rooms, legacy)).toThrow(
      expect.objectContaining({
        code: 'UNIDENTIFIED_CALLER',
        message: 'This call can’t use rooms. Sign in, or use an API key from Settings.',
      })
    );
  });

  it('reads as its account at the member gate, a door off the list, as before', () => {
    const answer = memberDirectory().resolveMember(capabilityCaller(legacy), 'read');
    expect(answer).toEqual({
      member: { kind: 'person', level: 'owner' },
      actsAs: { owner: OWNER },
    });
  });

  it('leaves a real API key on the owner’s account its answer at both', () => {
    expect(callerAuthor(rooms, realKey).id).toBe('owner-author');
    expect(memberDirectory().resolveMember(capabilityCaller(realKey), 'read')).toMatchObject({
      actsAs: { owner: OWNER },
    });
  });
});
