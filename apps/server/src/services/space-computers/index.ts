/**
 * The computer record (spec `space-computer-contract` §8 and §9, step W5,
 * DOR-5168): which computers this space's agents may run on, and where each
 * one runs. Space side. The only writer of `space_computers`; it writes no
 * placement before step W18.
 *
 * Its callers are the link and unlink routes (`routes/hub-link.ts`,
 * `routes/hub-computer-links.ts`), its own capabilities, and startup
 * (`startup/space-computers.ts`), which installs the store and repairs the
 * records. The tables move to the space store with item 16; no caller changes.
 *
 * @module services/space-computers
 */
import type { Db } from '@dorkos/db';
import { SpaceComputerStore } from './record-store.js';

export { SpaceComputerStore, type SpaceComputerRecord } from './record-store.js';
export {
  ComputerLinkRefusedError,
  linkFromCode,
  linkedByOwner,
  recordForChannel,
  recordUnlinked,
  repairLinkedComputers,
  type ChannelRow,
} from './records.js';

let installed: SpaceComputerStore | undefined;

/**
 * Install the store over the server's database. Startup calls it once.
 *
 * @param db - The server's database.
 * @returns The installed store.
 */
export function installSpaceComputerStore(db: Db): SpaceComputerStore {
  installed = new SpaceComputerStore(db);
  return installed;
}

/** The installed store, or `undefined` before startup installed it (and on an agent computer). */
export function spaceComputerStore(): SpaceComputerStore | undefined {
  return installed;
}
