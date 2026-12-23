import type { Db } from '@dorkos/db';
import { HOST_ID_PATTERN } from '@dorkos/shared/space-computers';
import { localSpaceId } from '../../lib/identity/space-id.js';
import { serverRolePolicy } from '../compose/role-policy.js';
import { ExtensionStartReceipts } from '../../services/core/runtime-seam/extension-start/receipt.js';
import { ExtensionStartIntents, getRunRecord } from '../../services/runs/index.js';
import type { ExtensionStartDestination } from '../../services/session/turn-port/extension-start.js';
import { extensionStartComputerReader } from '../space-computers.js';

/**
 * The space input to installRunRecord, after startSpaceComputers. Read the
 * record lazily. Missing identity keeps a configured starter from accepting
 * new work and existing offers from being mistaken for legacy starts.
 */
export function localExtensionSource(db: Db, role = serverRolePolicy().role) {
  if (role !== 'computer') return undefined;
  const spaceId = localSpaceId();
  const computers = extensionStartComputerReader();
  let source: ExtensionStartIntents | undefined;
  return () => {
    if (!source) {
      const record = getRunRecord();
      if (!record) throw new Error('The extension start owner is not ready.');
      source = new ExtensionStartIntents(db, record, spaceId, computers);
    }
    return source;
  };
}

/**
 * The computer input to createComputerTurnPort. Only the home's single own
 * record can name this destination. Recheck it on either side of a handover.
 */
export function localExtensionDestination(
  db: Db,
  role = serverRolePolicy().role
): ExtensionStartDestination | undefined {
  if (role !== 'computer') return undefined;
  const spaceId = localSpaceId();
  const own = extensionStartComputerReader()?.own();
  if (!spaceId || !HOST_ID_PATTERN.test(spaceId) || !own || !HOST_ID_PATTERN.test(own.id))
    return undefined;
  const place = { spaceId, computerId: own.id };
  return {
    receipts: new ExtensionStartReceipts(db, place),
    current() {
      const record = extensionStartComputerReader()?.get(own.id);
      return localSpaceId() === spaceId && record?.kind === 'own' && record.unlinkedAt === null
        ? { ...place }
        : undefined;
    },
  };
}
