/**
 * The computer-owner check (spec `member-checks` §9, M5): whether a signed-in
 * account is the owner of this computer, for this computer's own things (the
 * local browser today; workspaces, terminals and the runtimes' sign-ins as
 * they move). Computer side.
 *
 * **Only an identity test.** It asks nothing about place, session or agent:
 * each caller keeps those halves beside it (`personHereRefusal` and
 * `clearsTheAgentBar` in `lib/caller-authority.ts`). It never answers a member
 * question; the member gate answers those.
 *
 * **The owner's account is handed in.** This file imports nothing from
 * `core/auth` (the front door) or the space side: startup composes the reader
 * in one named file, `startup/steps/computer-owner.ts`, and puts it in the
 * slot here.
 *
 * **Unwired, it fails closed.** Before startup hands one over, `accountId()` is
 * `null` and `is` answers false for every account. An agent computer serves no
 * person, so startup wires a reader there that answers `null` too.
 *
 * @module services/core/computer-owner/computer-owner
 */

/** Who owns this computer, asked by the code that guards this computer's own things. */
export interface ComputerOwner {
  /**
   * Whether this signed-in account is the owner of this computer. No place,
   * no session, no agent test. False with no account, and false for every
   * account while there is no owner.
   *
   * @param user - The account the session gate proved, if any.
   */
  is(user: { userId: string } | undefined): boolean;
  /** The owner of this computer's account id, or `null` while there is none. */
  accountId(): string | null;
}

/**
 * The check over one reader of the owner's account id, read on every call: an
 * install gains its owner partway through its life, so a value captured at
 * boot would be wrong from then on. A reader that throws answers `null`, so
 * nobody is the owner: it fails closed.
 *
 * @param readOwnerId - The owner's account id, or `null` while there is none.
 */
export function computerOwnerOver(readOwnerId: () => string | null): ComputerOwner {
  const accountId = (): string | null => {
    try {
      return readOwnerId();
    } catch {
      return null;
    }
  };
  return {
    is: (user) => {
      if (user === undefined) return false;
      const owner = accountId();
      return owner !== null && user.userId === owner;
    },
    accountId,
  };
}

/** The check before startup hands one over: nobody owns this computer. */
export const UNWIRED_COMPUTER_OWNER: ComputerOwner = Object.freeze(computerOwnerOver(() => null));

let wired: ComputerOwner | undefined;

/**
 * Hand this computer's code the computer-owner check, or clear it. Only
 * `startup/steps/computer-owner.ts` may call it (`COMPUTER_OWNER_SLOT_BAN` in
 * the server's ESLint config); tests may set it directly.
 *
 * @param next - The check, or `undefined` to clear it.
 */
export function setComputerOwner(next: ComputerOwner | undefined): void {
  wired = next;
}

/** The computer-owner check, or the refusing one before startup hands it over. */
export function computerOwner(): ComputerOwner {
  return wired ?? UNWIRED_COMPUTER_OWNER;
}
