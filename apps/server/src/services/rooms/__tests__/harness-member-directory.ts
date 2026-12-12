/**
 * The member directory a room harness puts in the slot (member checks G8b): the one boot
 * wires, over the auth store, except that the harness's own owner fills in while the auth
 * store has none.
 *
 * A harness made with `ownerUserId` binds that account as the owner for the rooms'
 * `isOwnerAuthor`, but writes no account to the auth store. Since G8b the rooms' caller
 * checks ask the caller's `RoomViewer`, whose answers come from this directory, so without
 * this the two would disagree about who the owner is. Production reads both from the one
 * auth store, so they cannot. A real owner account wins, and a read that throws still throws,
 * so a test of the unreadable owner account sees exactly what production does.
 *
 * @module server/services/rooms/__tests__/harness-member-directory
 */
import { readOwnerAccount } from '../../core/auth/index.js';
import { ownerAccountExists } from '../../core/auth/gate-policy.js';
import { createPrivateSpaceDirectory } from '../../core/member-checks/index.js';
import { memberDirectory, setMemberDirectory } from '../../core/member-checks/member-directory.js';
import '../../../__tests__/wire-member-directory.js';

/**
 * Put a directory in the slot whose owner is the auth store's, or else the harness's.
 *
 * @param harnessOwner - Reads the harness's owner account id, or `null` for none.
 */
export function wireHarnessMemberDirectory(harnessOwner: () => string | null): void {
  const booted = memberDirectory();
  setMemberDirectory(
    createPrivateSpaceDirectory({
      ownerAccountId: () => readOwnerAccount()?.id ?? harnessOwner(),
      ownerExists: () => ownerAccountExists() || harnessOwner() !== null,
      loginOn: () => booted.loginOn({ private: true }),
    })
  );
}
