/**
 * A DorkOS Publish key from DorkOS Cloud, so a person on a linked install
 * pastes nothing (DOR-5683). The install asks Cloud with its own instance key
 * (`POST /v1/instances/publish-credential`, `@dork-labs/cloud-api`'s
 * `publish-credential.ts`), the same link and client managed remote access
 * asks for its credential with, and keeps the answer in the key store.
 *
 * It asks only when it must: when no key is kept, or when the Cloud key it
 * kept stops working. Two asks at once share one call, since each call ends
 * the key before it. A `publish_not_enabled` answer is remembered for a while,
 * per process and per link, so a page call does not reach Cloud every time.
 * A `plan_required` answer is never remembered: getting or renewing a plan
 * lifts it, so the next call after that asks again and works (DOR-5691).
 *
 * `plan_required` answers `{ refused: 'plan_required' }`, and the caller says
 * so. Every other way of not getting a key answers `undefined`, and the caller
 * says `no_account`: not linked, not enabled, Cloud unreachable or an answer
 * that does not read. The key itself never reaches a log; only a refusal's
 * code does.
 *
 * @module services/publishing/cloud-publish-key
 */
import { PublishCredentialSchema, V1_ROUTES } from '@dork-labs/cloud-api';
import { isCloudApiProblemError } from '@dork-labs/cloud-api/client';

import { logger } from '../../lib/logger.js';
import type { CloudV1Context } from '../core/cloud/v1-client.js';
import {
  isHttpsOrigin,
  type CloudPublishingKey,
  type PublishingKeyStore,
} from './publishing-key.js';

/**
 * How long a `publish_not_enabled` answer stands before Cloud is asked again.
 *
 * @internal Exported for testing.
 */
export const NOT_ENABLED_MEMO_MS = 10 * 60_000;

/** Cloud gave no key because the account has no active plan now. */
interface CloudPublishKeyRefusal {
  readonly refused: 'plan_required';
}

/** What one ask for a key answers. */
type CloudPublishKeyAnswer = CloudPublishingKey | CloudPublishKeyRefusal | undefined;

/** Asks DorkOS Cloud for this install's Publish key, and keeps it. */
export interface CloudPublishKeySource {
  /**
   * A fresh key from Cloud, kept in the key store; a refusal when the account
   * needs an active plan; `undefined` when Cloud gave none for any other
   * reason. Concurrent calls share one ask.
   */
  fetch(): Promise<CloudPublishKeyAnswer>;
}

/** What the source is built from. */
export interface CloudPublishKeySourceOptions {
  /** Where the key is kept. */
  readonly keys: Pick<PublishingKeyStore, 'setCloud'>;
  /** The current Cloud link, or `null` when this install is not linked. */
  readonly captureContext: () => CloudV1Context | null;
  /** The clock, for the `publish_not_enabled` memo. */
  readonly now?: () => number;
}

/**
 * The source over this install's Cloud link.
 *
 * @param options - The key store, the link and the clock.
 */
export function createCloudPublishKeySource(
  options: CloudPublishKeySourceOptions
): CloudPublishKeySource {
  const now = options.now ?? Date.now;
  let inFlight: Promise<CloudPublishKeyAnswer> | undefined;
  let notEnabled: { until: number; link: CloudV1Context } | undefined;

  async function ask(): Promise<CloudPublishKeyAnswer> {
    const setCloud = options.keys.setCloud;
    if (!setCloud) return undefined;
    const link = options.captureContext();
    if (link === null) return undefined;
    if (notEnabled && notEnabled.link.isCurrent() && now() < notEnabled.until) return undefined;
    notEnabled = undefined;
    let answer;
    try {
      answer = await link.client.post(
        V1_ROUTES.instancesPublishCredential,
        PublishCredentialSchema,
        { body: {} }
      );
    } catch (error) {
      const code = isCloudApiProblemError(error) ? error.problem.code : undefined;
      if (code === 'plan_required') return { refused: 'plan_required' };
      if (code === 'publish_not_enabled') {
        notEnabled = { until: now() + NOT_ENABLED_MEMO_MS, link };
      } else {
        logger.warn('[Publishing] DorkOS Cloud gave no Publish key', {
          code: code ?? (error instanceof Error ? error.name : typeof error),
        });
      }
      return undefined;
    }
    // A key for a link that ended meanwhile belongs to nobody here.
    if (!link.isCurrent() || !isHttpsOrigin(answer.apiOrigin)) return undefined;
    const kept = { key: answer.key, apiOrigin: answer.apiOrigin };
    await setCloud(kept);
    return kept;
  }

  return {
    fetch() {
      inFlight ??= ask()
        .catch(() => undefined)
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    },
  };
}
