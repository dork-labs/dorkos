/**
 * Which secrets the owner saved through this hub since a time, for the
 * confirmation after a sign-out (`hub-sessions-end.ts`): by kind and provider
 * only, never a name or a value, so the owner can be told what to rotate.
 *
 * Almost no secret store keeps the time a secret was written, so two sources
 * are joined:
 *
 * - **The write ledger** (`lib/secret-store/secret-write-ledger.ts`): one line
 *   per secret write on a hub, the newest 2,000 kept. It catches a secret
 *   written during the exposure and deleted since, which no store still
 *   holds. It is the one part that can fall short: a damaged ledger, or more
 *   writes since than it keeps, loses such a secret, and the hub logs it.
 * - **The inventory**: every secret the hub holds now, read from each store
 *   ({@link HeldSecretSource}). A store keeps no time per secret, so each one
 *   is stamped with its store's last-modified time, which is never earlier
 *   than the secret's own write. A secret whose store changed at or after the
 *   since-time could have been written since, so it is listed: the safe
 *   reading. A store file that does not parse is listed by what it is for,
 *   never dropped. Secrets kept outside these stores (a runtime's own
 *   sign-in folder) are not listed; a hub signs no runtime in.
 *
 * With no since-time, the exposure may have started at any time: every
 * secret held and every ledger line is listed. The list is newest first and
 * capped at what the contract takes (Cloud reads a full list as "and maybe
 * more"). `MCP_API_KEY`, set in the environment, cannot be revoked by the
 * hub, so it is listed every time it is set.
 *
 * @module services/core/hub/secret-writes
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  HUB_SECRET_SETTINGS_WRITTEN_MAX,
  type HubSecretSettingWritten,
} from '@dork-labs/cloud-api';

import { assertValidExtensionId } from '@dorkos/shared/extension-id';

import { env } from '../../../env.js';
import { logger } from '../../../lib/logger.js';
import { EXTENSION_SECRETS_FOLDER } from '../../../lib/secret-store/extension-secrets.js';
import {
  readSecretWriteLedger,
  secretPairFor,
  type SecretPair,
} from '../../../lib/secret-store/secret-write-ledger.js';

/** One secret a store holds now, and when its store last changed. */
export interface HeldSecret extends SecretPair {
  /** The store's last-modified time (ISO 8601): never earlier than this secret's write. */
  storeChangedAt: string;
}

/** One place this hub holds secrets in. */
export interface HeldSecretSource {
  /** For the log when it cannot be read. */
  name: string;
  /** Every secret it holds now. Throws when it cannot tell, and the list fails. */
  held: (dorkHome: string) => Promise<HeldSecret[]>;
}

/**
 * A store file's last-modified time, or `null` when there is no file (and so
 * nothing held in it).
 *
 * @param file - The store's file.
 */
export function storeChangedAt(file: string): string | null {
  try {
    return fs.statSync(file).mtime.toISOString();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Whether a file name in the stores folder names a store at all. */
function isStoreId(storeId: string): boolean {
  try {
    assertValidExtensionId(storeId);
    return true;
  } catch {
    return false;
  }
}

/**
 * A store file's secret names, never its values; `null` when it does not
 * parse. Read strictly here, where the store itself reads a damaged file as
 * empty.
 */
function storeKeys(file: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.keys(parsed)
      : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
}

/**
 * Every encrypted store (`lib/secret-store/extension-secrets.ts`): the shared
 * runtime credentials, MCP sign-ins and each mini app's own. Names are read,
 * never values. A store that does not parse is listed once, by what it is
 * for; a file that names no store is passed over.
 */
export const encryptedStoresSource: HeldSecretSource = {
  name: 'encrypted stores',
  held: async (dorkHome) => {
    const dir = path.join(dorkHome, EXTENSION_SECRETS_FOLDER);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((file) => file.endsWith('.json'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const held: HeldSecret[] = [];
    for (const file of files) {
      const storeId = file.slice(0, -'.json'.length);
      if (!isStoreId(storeId)) continue;
      const changedAt = storeChangedAt(path.join(dir, file));
      if (changedAt === null) continue;
      const keys = storeKeys(path.join(dir, file));
      if (keys === null) {
        logger.warn('[Hub] A secret store could not be read; it is listed whole', { storeId });
        const pair = secretPairFor(storeId, '');
        if (pair) held.push({ ...pair, storeChangedAt: changedAt });
        continue;
      }
      for (const key of keys) {
        const pair = secretPairFor(storeId, key);
        if (pair) held.push({ ...pair, storeChangedAt: changedAt });
      }
    }
    return held;
  },
};

/**
 * The secrets saved since `since` (every one when `null`), newest first, at
 * most {@link HUB_SECRET_SETTINGS_WRITTEN_MAX}. Throws when a store cannot be
 * read, so the hub refuses rather than confirm a short list.
 *
 * @param dorkHome - The data directory.
 * @param since - When the exposure may have started, or `null` for any time.
 * @param sources - The places to read (`startup/hub/hub-sessions-end.ts` wires the live ones).
 * @param now - The clock, for tests.
 */
export async function secretSettingsWrittenSince(
  dorkHome: string,
  since: string | null,
  sources: readonly HeldSecretSource[],
  now: () => Date = () => new Date()
): Promise<HubSecretSettingWritten[]> {
  const from = since === null ? Number.NEGATIVE_INFINITY : Date.parse(since);
  const isSince = (at: string) => Date.parse(at) >= from;
  const listed = readSecretWriteLedger(dorkHome).filter((line) => isSince(line.writtenAt));
  for (const source of sources) {
    for (const secret of await source.held(dorkHome)) {
      // No time of its own: listed when its store changed at or after the
      // since-time, since it could have been written then.
      if (isSince(secret.storeChangedAt)) {
        listed.push({
          kind: secret.kind,
          provider: secret.provider,
          writtenAt: secret.storeChangedAt,
        });
      }
    }
  }
  // The hub cannot revoke a key set in its environment: always listed.
  if (env.MCP_API_KEY) {
    listed.push({ kind: 'access-token', provider: 'dorkos', writtenAt: now().toISOString() });
  }
  const seen = new Set<string>();
  return listed
    .filter((entry) => {
      const key = `${entry.kind}|${entry.provider}|${entry.writtenAt}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(b.writtenAt) - Date.parse(a.writtenAt))
    .slice(0, HUB_SECRET_SETTINGS_WRITTEN_MAX);
}
