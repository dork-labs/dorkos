/**
 * What the computer record's tests share: spent codes as the code book makes
 * them, a computer's row fields, and the link and the repair over the relay's
 * real file of linked computers, as the link route and startup run them.
 *
 * @module services/space-computers/__tests__/record-fixtures
 */
import { randomBytes } from 'node:crypto';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { LinkCodeTarget } from '@dorkos/shared/space-computers';
import { LinkCodeBook, type RedeemedLinkCode } from '../../core/hub-relay/link-codes.js';
import {
  readLinkedComputersChecked,
  relaySecretHash,
  setLinkedComputerHostId,
  storeLinkedComputer,
  type LinkComputerInput,
} from '../../core/hub-relay/computer-store.js';
import type { SpaceComputerStore } from '../record-store.js';
import { linkFromCode, repairLinkedComputers } from '../records.js';

/** A person who mints codes. */
export const PERSON: AuditActor = { accountId: 'acct_owner', kind: 'person', name: 'Ada' };

/** An agent that mints codes. */
export const AGENT: AuditActor = { accountId: 'acct_owner', kind: 'agent', name: 'Scout' };

/**
 * A spent code, exactly as the code book makes one.
 *
 * @param target - What the code makes the computer.
 * @param mintedBy - Who minted it.
 */
export function redeemed(target: LinkCodeTarget, mintedBy?: AuditActor): RedeemedLinkCode {
  const codes = new LinkCodeBook();
  const result = codes.consume(codes.mint(target, mintedBy).code);
  if (!result.ok) throw new Error('the code did not redeem');
  return result;
}

/** A computer's public key, made up. */
export const key = () => randomBytes(32).toString('base64url');

/**
 * A computer's row fields, as its signed request names them.
 *
 * @param computerId - Its channel id.
 * @param computerKey - Its key.
 */
export function row(computerId: string, computerKey = key()): Omit<LinkComputerInput, 'role'> {
  return {
    computerId,
    secretHash: relaySecretHash(randomBytes(32).toString('base64url')),
    computerKey,
    computerName: `Box ${computerId}`,
    linkedVia: 'https',
  };
}

/**
 * Link an agent computer as the link route does: in the queue, the record,
 * then its row, reading the rows inside.
 *
 * @param store - The records.
 * @param home - The data folder.
 * @param code - The spent code.
 * @param fields - The computer's row fields.
 * @param onWrite - Called as each row write starts.
 */
export function link(
  store: SpaceComputerStore,
  home: string,
  code: RedeemedLinkCode,
  fields: Omit<LinkComputerInput, 'role'>,
  onWrite?: () => void
) {
  return linkFromCode(store, code, {
    computerId: fields.computerId,
    computerKey: fields.computerKey,
    computerName: fields.computerName ?? fields.computerId,
    rows: () => readLinkedComputersChecked(home),
    writeRow: async (hostId) => {
      onWrite?.();
      await storeLinkedComputer({ ...fields, role: 'agent-computer', hostId }, home);
    },
  });
}

/**
 * The boot's repair over the real file, as startup runs it.
 *
 * @param store - The records.
 * @param home - The data folder.
 * @param writeHostId - The row writer; the real one by default.
 */
export function repair(
  store: SpaceComputerStore,
  home: string,
  writeHostId: (computerId: string, hostRef: string) => Promise<boolean> = (computerId, hostRef) =>
    setLinkedComputerHostId(computerId, hostRef, home)
) {
  return repairLinkedComputers(store, {
    read: () => readLinkedComputersChecked(home),
    writeHostId,
  });
}
