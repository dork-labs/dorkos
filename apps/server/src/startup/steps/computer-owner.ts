/**
 * Hand this computer's code the computer-owner check (spec `member-checks`
 * §9.1, G10), composed from the front door's owner read in `core/auth`.
 *
 * The one file that wires the owner's reader into the check: the owner-checks
 * ratchet exempts it by name (§11.3), Security's path list names it, and only
 * it may fill the slot (`COMPUTER_OWNER_SLOT_BAN` in the server's ESLint
 * config). It reads `readOwnerAccount` through `core/auth/index.ts`, the same
 * seam `isInstallOwner` reads, so on a Mac both name the same account. It never
 * reads the owner through the person gate: that reader leaves the gate in G11.
 *
 * The reader runs on every call, never once at startup: an install gains its
 * owner partway through its life. An agent computer serves no person, so there
 * it answers `null` and nobody is the owner.
 *
 * Runs at the config step, beside the person gate, before anything is served.
 * Harness boot wires it too. A composition root: it may import every side.
 *
 * @module startup/steps/computer-owner
 */
import { readOwnerAccount } from '../../services/core/auth/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../services/core/computer-owner/computer-owner.js';
import { isAgentComputer } from '../../services/core/server-role/role-checks.js';

/** The owner of this computer's account id, read now: `null` on an agent computer. */
function ownerAccountId(): string | null {
  if (isAgentComputer()) return null;
  return readOwnerAccount()?.id ?? null;
}

/**
 * Fill the computer-owner slot with this server's own check. It takes no
 * reader, so no call site can hand in another.
 */
export function wireComputerOwner(): void {
  setComputerOwner(computerOwnerOver(ownerAccountId));
}
