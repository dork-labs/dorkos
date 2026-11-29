/**
 * Makes this computer's member directory and puts it in the port's slot (spec
 * `member-checks` §6.1, G4). The private space is the only space a Mac or a
 * person's DorkOS in the cloud serves, so its directory is the one. Item 16
 * puts the space store's directory here instead, and no caller changes.
 *
 * This file does that wiring and nothing else. It hands the directory its two
 * owner reads, `readOwnerAccount` and `ownerAccountExists`, as values: they are
 * the directory's own reads (§6.3), so the owner-checks ratchet exempts this
 * file by name, beside `services/core/member-checks/`. It reads the owner
 * nowhere else (`__tests__/member-directory-wiring.test.ts` pins both). It is the
 * only server file that may fill the slot (`MEMBER_DIRECTORY_SLOT_BAN` in the
 * server's ESLint config): a call site cannot hand in another directory.
 *
 * @module startup/member-directory
 */
import { readOwnerAccount } from '../services/core/auth/index.js';
import { ownerAccountExists } from '../services/core/auth/gate-policy.js';
import {
  createPrivateSpaceDirectory,
  memberDirectoryWired,
  type MemberDirectory,
} from '../services/core/member-checks/index.js';
import { setMemberDirectory } from '../services/core/member-checks/member-directory.js';

/**
 * Put the private-space directory, over the auth store, in the slot. Called once,
 * before the rooms are wired; tests import `__tests__/wire-member-directory.ts` for it.
 *
 * @returns The directory now in the slot.
 */
export function wireMemberDirectory(): MemberDirectory {
  const directory = createPrivateSpaceDirectory({
    ownerAccountId: () => readOwnerAccount()?.id ?? null,
    ownerExists: ownerAccountExists,
  });
  setMemberDirectory(directory);
  return directory;
}

/**
 * Refuse to go on booting without a member directory. An empty slot answers every
 * caller "not a member", so a server that forgot to wire it would refuse every room
 * call; a boot error says why at once instead.
 *
 * @throws {Error} When no directory is in the slot.
 */
export function requireMemberDirectory(): void {
  if (!memberDirectoryWired()) {
    throw new Error(
      'Startup: the member directory is not wired. Call wireMemberDirectory() before the rooms.'
    );
  }
}
