/**
 * The computer records at boot (spec `space-computer-contract` §8, step W5,
 * DOR-5168): install the store, make the home's own record once, and repair
 * the linked computers' records.
 *
 * Only a home keeps records: a person's computer and a hub. An agent computer
 * is never one: it installs no store, and its doors refuse for good, saying its
 * home keeps them.
 *
 * The repair is the link's own write (`repairLinkedComputers`): an agent
 * computer's row with no valid record gets one, as `added`, with no minter and
 * a `repaired` event, so it never reads as linked by the space's owner; a
 * record no row names is marked unlinked. A row that is not an agent
 * computer's is left as it is. A file that does not parse changes nothing.
 *
 * The home's own record is named "This computer", never this computer's own
 * name, which often holds a person's name and would reach every caller of the
 * reads; a person renames it. It keeps this install's one-way hash beside its
 * id, as provenance lines sign it (`dork:host:` and the first 32 hex of
 * `sha256("dork:host:v1:" + lowercase(install id))`), so the two can be
 * joined; which of the two `dork:host:` means is DOR-5586's. The install id
 * is only read here, never made: the connectors make it earlier in the same
 * boot (`steps/core-stores.ts`), and a record without it keeps no hash.
 *
 * @module startup/space-computers
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '@dorkos/db';
import { INSTANCE_ID_FILENAME } from '../lib/instance-id.js';
import { logger } from '../lib/logger.js';
import type { ServerRole } from '../lib/server-role.js';
import {
  readLinkedComputersChecked,
  setLinkedComputerHostId,
} from '../services/core/hub-relay/index.js';
import {
  installSpaceComputerStore,
  keepNoComputerRecords,
  repairLinkedComputers,
} from '../services/space-computers/index.js';

/** The home's own record's name, until a person renames it. */
export const OWN_COMPUTER_NAME = 'This computer';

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

/** This install's one-way hash, or null when it has no install id yet. */
async function ownInstallHash(dorkHome: string): Promise<string | null> {
  try {
    const id = (await readFile(path.join(dorkHome, INSTANCE_ID_FILENAME), 'utf8')).trim();
    return id ? installHostHash(id) : null;
  } catch {
    return null;
  }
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
  if (input.role === 'agent-computer') {
    keepNoComputerRecords();
    return;
  }
  const store = installSpaceComputerStore(input.db);
  try {
    store.ensureOwn({
      name: OWN_COMPUTER_NAME,
      installHostHash: await ownInstallHash(input.dorkHome),
    });
    const repaired = await repairLinkedComputers(store, {
      read: () => readLinkedComputersChecked(input.dorkHome),
      writeHostId: (computerId, hostRef) =>
        setLinkedComputerHostId(computerId, hostRef, input.dorkHome),
    });
    if (repaired.made > 0 || repaired.unlinked > 0 || repaired.failed > 0) {
      logger.info('[SpaceComputers] repaired the computer records', {
        made: repaired.made,
        unlinked: repaired.unlinked,
        failed: repaired.failed,
      });
    }
  } catch (error) {
    logger.warn('[SpaceComputers] the computer records could not be repaired', {
      error: (error as Error).name,
    });
  }
}
