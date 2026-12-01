/**
 * The computer records at boot (spec `space-computer-contract` §8, step W5,
 * DOR-5168): install the store, make the home's own record once, and repair
 * the linked computers' records.
 *
 * Only a home keeps records: a person's computer and a hub. An agent computer
 * is never one, so it installs nothing and its doors say DorkOS is starting.
 *
 * The repair is the link's own write (`repairLinkedComputers`): an agent
 * computer's row with no valid record gets one, as `added`, with no minter, so
 * it never reads as linked by the space's owner; a record no row names is marked
 * unlinked. A Mac linked to a hub for its chats is never given a record.
 *
 * The home's own record keeps this install's one-way hash beside its id, as
 * provenance lines sign it (`dork:host:` and the first 32 hex of
 * `sha256("dork:host:v1:" + lowercase(install id))`), so the two can be joined;
 * which of the two `dork:host:` means is DOR-5586's.
 *
 * @module startup/space-computers
 */
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import type { Db } from '@dorkos/db';
import { SpaceComputerNameSchema } from '@dorkos/shared/space-computers';
import { getOrCreateInstanceId } from '../lib/instance-id.js';
import { logger } from '../lib/logger.js';
import type { ServerRole } from '../lib/server-role.js';
import { readLinkedComputers, setLinkedComputerHostId } from '../services/core/hub-relay/index.js';
import {
  installSpaceComputerStore,
  repairLinkedComputers,
} from '../services/space-computers/index.js';

/** The home's own record's name when this computer's own name won't do. */
const OWN_NAME_FALLBACK = 'This computer';

/**
 * The home's own record's name: this computer's name, without `.local`, when
 * it is one a person could read.
 *
 * @param raw - The computer's name, as the system gives it.
 */
export function ownComputerName(raw: string): string {
  const name = raw
    .replace(/\.local$/i, '')
    .slice(0, 64)
    .trim();
  return SpaceComputerNameSchema.safeParse(name).success ? name : OWN_NAME_FALLBACK;
}

/**
 * An install's one-way hash, as provenance lines sign it.
 *
 * @param installId - The install's id.
 */
export function installHostHash(installId: string): string {
  return createHash('sha256')
    .update(`dork:host:v1:${installId.toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

/**
 * Install the computer records and repair them. Logs and goes on when the
 * repair fails: a record is made again at the next boot or link.
 *
 * @param input - The database, the data folder and this server's role.
 */
export async function startSpaceComputers(input: {
  db: Db;
  dorkHome: string;
  role: ServerRole;
}): Promise<void> {
  if (input.role === 'agent-computer') return;
  const store = installSpaceComputerStore(input.db);
  try {
    store.ensureOwn({
      name: ownComputerName(hostname()),
      installHostHash: installHostHash(await getOrCreateInstanceId(input.dorkHome)),
    });
    const repaired = await repairLinkedComputers(store, {
      read: () => readLinkedComputers(input.dorkHome),
      writeHostId: (computerId, hostRef) =>
        setLinkedComputerHostId(computerId, hostRef, input.dorkHome),
    });
    if (repaired.made > 0 || repaired.unlinked > 0) {
      logger.info('[SpaceComputers] repaired the computer records', repaired);
    }
  } catch (error) {
    logger.warn('[SpaceComputers] the computer records could not be repaired', {
      error: (error as Error).name,
    });
  }
}
