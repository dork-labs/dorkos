/**
 * The one home an agent computer's data folder works for (spec
 * `space-computer-contract` §4.3 and §7.2, step W20 S4a).
 *
 * Everything in the folder (its chats, its agents' copies, the reports still
 * to send) came from the home that linked it, so the first home it is linked
 * to is its home for good. The same home links again as often as it likes; for
 * another one the computer needs a data folder of its own.
 *
 * A home is known by its public key, which it proves on every connection and
 * never replaces (`hub/hub-signing-key.ts`). Its address may change. A home that
 * lost its key file is a new home, so its computers need new data folders too.
 * The key is kept in a file beside the pin, written once and kept when the pin goes.
 *
 * @module services/core/session-relay/link/folder-home
 */
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../../../../lib/logger.js';
import { claimSecretText } from '../../../../lib/secret-store/secret-file.js';

/** The file the home's public key is kept in, inside the relay's folder. */
const HOME_KEY_FILE = 'home-key';

/** The relay's folder inside the data folder, as `pin-store.ts` names it. */
const homeKeyPath = (dorkHome: string) => path.join(dorkHome, 'session-relay', HOME_KEY_FILE);

/** An agent computer's pin was about to be saved in another home's data folder. */
export class FolderHasHomeError extends Error {
  constructor() {
    super('This data folder belongs to another DorkOS');
    this.name = 'FolderHasHomeError';
  }
}

/** The key of the folder's home, or `undefined` when none is saved. */
function savedHomeKey(dorkHome: string): string | undefined {
  try {
    return fs.readFileSync(homeKeyPath(dorkHome), 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Whether the data folder may be linked to a home: it has none yet, or it is this one.
 *
 * @param dorkHome - The data folder.
 * @param homeKey - The home's public key.
 * @throws When the saved key is there and cannot be read.
 */
export function folderTakesHome(dorkHome: string, homeKey: string): boolean {
  const saved = savedHomeKey(dorkHome);
  return saved === undefined || saved === homeKey;
}

/** Data folders whose home's key could not be saved, each logged once by this process. */
const toldUnsaved = new Set<string>();

/**
 * Make a home the data folder's own when it has none, and say whether it is.
 * The key is written once; every later call only reads it, so a full disk
 * never cuts off the folder's own home. While the key cannot be saved the
 * folder still has no other home, so the answer is yes, and the next call
 * tries again.
 *
 * @param dorkHome - The data folder.
 * @param homeKey - The home's public key.
 * @throws When the saved key is there and cannot be read.
 */
export function settleFolderHome(dorkHome: string, homeKey: string): boolean {
  const saved = savedHomeKey(dorkHome);
  if (saved !== undefined) return saved === homeKey;
  try {
    return claimSecretText(homeKeyPath(dorkHome), homeKey, 0o600).value === homeKey;
  } catch (error) {
    if (!toldUnsaved.has(dorkHome)) {
      toldUnsaved.add(dorkHome);
      logger.warn('[SessionRelay] Could not save whose data folder this is; it is tried again', {
        error: (error as Error).name,
      });
    }
    return true;
  }
}
