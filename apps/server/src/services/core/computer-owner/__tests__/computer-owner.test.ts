/**
 * The computer-owner check (spec `member-checks` §9.1, V20; Security t2d, R1): it names the
 * account `readOwnerAccount` names, read on every call, and nobody unwired, on an agent
 * computer or when its reader throws. On a Mac it agrees with the front door's `isInstallOwner`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { env } from '../../../../env.js';
import { readOwnerAccount } from '../../auth/index.js';
import { isInstallOwner } from '../../auth/install-owner.js';
import { wireComputerOwner } from '../../../../startup/steps/computer-owner.js';
import { setTestOwner } from '../../../../routes/__tests__/test-owner.js';
import { computerOwner, computerOwnerOver, setComputerOwner } from '../computer-owner.js';

const OWNER = { userId: 'made-up-owner' };
const GUEST = { userId: 'made-up-guest' };

afterEach(() => {
  wireComputerOwner();
  setTestOwner(null);
});

describe('the computer-owner check', () => {
  it('names the owner readOwnerAccount names, before and after one exists, without rewiring', () => {
    // Purpose: fails if the reader is captured at wiring, or names another account.
    setTestOwner(null);
    wireComputerOwner();
    expect(computerOwner().accountId()).toBe(readOwnerAccount()?.id ?? null);
    expect(computerOwner().accountId()).toBeNull();
    expect(computerOwner().is(OWNER)).toBe(false);
    setTestOwner(OWNER.userId);
    expect(computerOwner().accountId()).toBe(readOwnerAccount()?.id);
    expect(computerOwner().is(OWNER)).toBe(true);
  });

  it('agrees with isInstallOwner on a Mac for the owner, another account and no account', () => {
    // Purpose: fails if the local browser and the front door could disagree about the owner.
    setTestOwner(OWNER.userId);
    for (const user of [OWNER, GUEST, undefined]) {
      expect(computerOwner().is(user)).toBe(isInstallOwner(user));
    }
    expect(computerOwner().is(OWNER)).toBe(true);
  });

  it('names nobody on an agent computer, even with an owner account in the store', () => {
    // Purpose: fails if an agent computer, which serves no person, has an owner.
    setTestOwner(OWNER.userId);
    const role = env.DORKOS_SERVER_ROLE;
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    try {
      expect(computerOwner().accountId()).toBeNull();
      expect(computerOwner().is(OWNER)).toBe(false);
    } finally {
      env.DORKOS_SERVER_ROLE = role;
    }
    expect(computerOwner().is(OWNER)).toBe(true);
  });

  it('fails closed unwired, and when its reader throws', () => {
    // Purpose: fails if an empty slot or a broken owner read lets any account through.
    setTestOwner(OWNER.userId);
    setComputerOwner(undefined);
    expect(computerOwner().accountId()).toBeNull();
    expect(computerOwner().is(OWNER)).toBe(false);
    setComputerOwner(
      computerOwnerOver(() => {
        throw new Error('made-up broken store');
      })
    );
    expect(computerOwner().accountId()).toBeNull();
    expect(computerOwner().is(OWNER)).toBe(false);
  });
});
