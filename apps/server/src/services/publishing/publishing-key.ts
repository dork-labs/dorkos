/**
 * The account key for DorkOS Publish (spec `publish-and-share` §13, §17 "The
 * account's key"): a person sets it in Settings, or, on an install linked to
 * DorkOS Cloud, Cloud gives one (`cloud-publish-key.ts`). Each is kept as a
 * credential in the same encrypted store the runtime credentials use
 * (`EncryptedFileCredentialStore`, AES-256-GCM under `{dorkHome}`), under its
 * own fixed name, so where a key came from is the name it is kept under.
 * Config never holds either.
 *
 * A person's key always wins, and nothing replaces it but a person. A key from
 * Cloud is kept with the origin Cloud named for it.
 *
 * It is read only to call DorkOS Publish, and never returned by any door,
 * written to a log, an audit row or an error.
 *
 * @module services/publishing/publishing-key
 */
import type { CredentialStore } from '../core/credential-provider.js';

/**
 * The one name a person's key is stored under.
 *
 * @internal Exported for testing.
 */
export const PUBLISHING_KEY_NAME = 'dorkos-publish-key';

/**
 * The one name a key from DorkOS Cloud is stored under, with its origin.
 *
 * @internal Exported for testing.
 */
export const PUBLISHING_CLOUD_KEY_NAME = 'dorkos-publish-cloud-key';

/** A key this install holds, and where it came from. */
export type PublishingKeyEntry =
  | { readonly source: 'person'; readonly key: string }
  | { readonly source: 'cloud'; readonly key: string; readonly apiOrigin: string };

/** A key from DorkOS Cloud, as it is kept. */
export interface CloudPublishingKey {
  readonly key: string;
  /** The DorkOS Publish origin Cloud named for it: `https:` only. */
  readonly apiOrigin: string;
}

/** Where the key lives: set it, forget it, read it to call the service. */
export interface PublishingKeyStore {
  /** The key, or `undefined` when none is set or the store cannot be read. */
  read(): Promise<string | undefined>;
  /** The key and where it came from: a person's first, else Cloud's. */
  readEntry?(): Promise<PublishingKeyEntry | undefined>;
  /** Keep a person's key, in place of any earlier one. */
  set(key: string): Promise<void>;
  /** Keep a key from DorkOS Cloud, in place of Cloud's earlier one. */
  setCloud?(entry: CloudPublishingKey): Promise<void>;
  /** Forget every key: a person's and Cloud's. */
  clear(): Promise<void>;
}

/**
 * Whether `value` is an `https:` origin a Cloud key may be sent to.
 *
 * @param value - The origin Cloud named.
 */
export function isHttpsOrigin(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** A kept Cloud key, or `undefined` when it does not read as one. */
function cloudEntryOf(raw: string | undefined): PublishingKeyEntry | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { key, apiOrigin } = parsed as Record<string, unknown>;
    if (typeof key !== 'string' || key.length === 0) return undefined;
    if (typeof apiOrigin !== 'string' || !isHttpsOrigin(apiOrigin)) return undefined;
    return { source: 'cloud', key, apiOrigin };
  } catch {
    return undefined;
  }
}

/**
 * The key store over the encrypted credential store.
 *
 * @param credentials - The store the runtime credentials use.
 */
export function createPublishingKeyStore(credentials: CredentialStore): PublishingKeyStore {
  async function get(name: string): Promise<string | undefined> {
    try {
      const value = await credentials.get(name);
      return value && value.length > 0 ? value : undefined;
    } catch {
      return undefined;
    }
  }
  async function readEntry(): Promise<PublishingKeyEntry | undefined> {
    const person = await get(PUBLISHING_KEY_NAME);
    if (person) return { source: 'person', key: person };
    return cloudEntryOf(await get(PUBLISHING_CLOUD_KEY_NAME));
  }
  return {
    async read() {
      return (await readEntry())?.key;
    },
    readEntry,
    async set(key) {
      await credentials.put(PUBLISHING_KEY_NAME, key);
    },
    async setCloud({ key, apiOrigin }) {
      if (!isHttpsOrigin(apiOrigin)) throw new Error('A Cloud key needs an https: origin.');
      await credentials.put(PUBLISHING_CLOUD_KEY_NAME, JSON.stringify({ key, apiOrigin }));
    },
    async clear() {
      await credentials.delete(PUBLISHING_KEY_NAME);
      await credentials.delete(PUBLISHING_CLOUD_KEY_NAME);
    },
  };
}
