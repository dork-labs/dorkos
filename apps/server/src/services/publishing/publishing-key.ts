/**
 * The account key for DorkOS Publish (spec `publish-and-share` §13, §17 "The
 * account's key"): a person sets it in Settings, and it is kept as a
 * credential in the same encrypted store the runtime credentials use
 * (`EncryptedFileCredentialStore`, AES-256-GCM under `{dorkHome}`), under one
 * fixed name. Config never holds it.
 *
 * It is read only to call DorkOS Publish, and never returned by any door,
 * written to a log, an audit row or an error.
 *
 * @module services/publishing/publishing-key
 */
import type { CredentialStore } from '../core/credential-provider.js';

/** The one name the key is stored under. */
export const PUBLISHING_KEY_NAME = 'dorkos-publish-key';

/** Where the key lives: set it, forget it, read it to call the service. */
export interface PublishingKeyStore {
  /** The key, or `undefined` when none is set or the store cannot be read. */
  read(): Promise<string | undefined>;
  /** Keep a new key, in place of any earlier one. */
  set(key: string): Promise<void>;
  /** Forget the key. */
  clear(): Promise<void>;
}

/**
 * The key store over the encrypted credential store.
 *
 * @param credentials - The store the runtime credentials use.
 */
export function createPublishingKeyStore(credentials: CredentialStore): PublishingKeyStore {
  return {
    async read() {
      try {
        const key = await credentials.get(PUBLISHING_KEY_NAME);
        return key && key.length > 0 ? key : undefined;
      } catch {
        return undefined;
      }
    },
    async set(key) {
      await credentials.put(PUBLISHING_KEY_NAME, key);
    },
    async clear() {
      await credentials.delete(PUBLISHING_KEY_NAME);
    },
  };
}
