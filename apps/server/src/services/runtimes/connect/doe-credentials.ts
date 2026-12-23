/**
 * Encrypted DorkOS key setup with endpoint-scoped references and no vendor process.
 *
 * Each config section it writes is reported as a `config_write` record on the
 * turn port's facts sink, by the Doe runtime with no run or chat, so the
 * computer's own write is attributed to the computer. The space side writes
 * today's audit row (`runs/records/`), so this computer code imports no audit writer.
 */
import { isDoeProfileId } from '@dorkos/shared/runtime-connect';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { createHash, randomUUID } from 'node:crypto';
import {
  DoeInferenceConfigSchema,
  type DoeInferenceConfig,
  type UserConfig,
} from '@dorkos/shared/config-schema';
import { credentialStore, type CredentialStore } from '../../core/credential-provider.js';
import { configReadWriter } from '../../core/config-port.js';
import { recordProducer } from '../../core/record-producer/record-producer.js';
import { logger } from '../../../lib/logger.js';
import type { ConfigReadWrite } from './persist-provider-credential.js';
import { ConnectError } from './connect-error.js';

const report = recordProducer('doe-credentials', ['config_write']);

/** A config section in a record. */
type JsonValue = ComputerRecordOf<'config_write'>['before'];

/** A config section as plain JSON, the way the config file keeps it: unset keys are left out. */
function asJson(section: unknown): JsonValue {
  return section === undefined ? null : (JSON.parse(JSON.stringify(section)) as JsonValue);
}

/**
 * Report one config section's write. Recording never fails the setup: a
 * report that throws is logged, never raised.
 */
function reportConfigWrite(
  subsystem: string,
  section: keyof UserConfig,
  before: unknown,
  after: unknown
): void {
  try {
    report({
      kind: 'config_write',
      actor: { kind: 'runtime', runtime: 'doe' },
      at: Date.now(),
      subsystem,
      section,
      before: asJson(before),
      after: asJson(after),
    });
  } catch (error) {
    logger.warn('[doe] a config write could not be recorded', {
      producer: 'doe-credentials',
      kind: 'config_write',
      section,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Credential registry key for exactly one endpoint, including its path. */
export function doeCredentialId(endpoint: string, profileId?: string): string {
  const url = new URL(endpoint).href;
  const identity = profileId === undefined ? url : JSON.stringify([url, profileId]);
  return `doe-${createHash('sha256').update(identity).digest('hex')}`;
}

/** Reject subscription credentials before a store, config read, or HTTP request. */
export function validateDoeSecret(secret: string): void {
  if (!secret.trim()) throw new ConnectError('Enter an API key.', 400);
  if (secret.trim().startsWith('sk-ant-oat')) {
    throw new ConnectError(
      'Anthropic subscription tokens cannot run DorkOS agents. Use an API key.',
      400
    );
  }
}

/** Injectable write ports; no validation request sends a secret to an inferred endpoint. */
export interface StoreDoeCredentialDeps {
  store?: CredentialStore;
  config?: ConfigReadWrite;
  /** Save a new, explicitly named account instead of the default. */
  profileId?: string;
}

/** Save an explicitly supplied key and inference metadata. Return metadata only. */
export async function storeDoeCredential(
  input: DoeInferenceConfig,
  secret: string,
  deps: StoreDoeCredentialDeps = {}
): Promise<DoeInferenceConfig> {
  validateDoeSecret(secret);
  const inference = DoeInferenceConfigSchema.parse(input);
  if (inference.source !== 'api-key') throw new ConnectError('Choose an API key source.', 400);
  const store = deps.store ?? credentialStore;
  const config = deps.config ?? configReadWriter();
  const { profileId } = deps;
  if (profileId !== undefined && !isDoeProfileId(profileId))
    throw new ConnectError('Choose another account name.', 400);
  const id = doeCredentialId(inference.endpoint, profileId);
  const ref = await store.put(`${id}-${randomUUID()}`, secret.trim());
  // The asynchronous encrypted write must not pin stale config sections.
  let previousProviders: UserConfig['providers'];
  let previousRuntimes: UserConfig['runtimes'];
  try {
    previousProviders = config.get('providers');
    previousRuntimes = config.get('runtimes');
  } catch {
    await store.delete(ref.slice('file:'.length)).catch(() => {});
    throw new ConnectError('Could not save the API key.', 500);
  }
  const next = {
    ...inference,
    credentialRef: ref,
    credentialEndpoint: new URL(inference.endpoint).href,
  };
  if (profileId !== undefined) {
    const { doe } = previousRuntimes;
    // Check after the asynchronous write. Concurrent registrations must not replace each other.
    if (Object.hasOwn(doe.profiles ?? {}, profileId)) {
      await store.delete(ref.slice('file:'.length)).catch(() => {});
      throw new ConnectError('This account name is already in use.', 409);
    }
    const updated = {
      ...previousRuntimes,
      doe: { ...doe, profiles: { ...doe.profiles, [profileId]: next } },
    };
    try {
      config.set('runtimes', updated);
    } catch {
      await store.delete(ref.slice('file:'.length)).catch(() => {});
      throw new ConnectError('Could not save the account.', 500);
    }
    reportConfigWrite('the DorkOS account setup', 'runtimes', previousRuntimes, updated);
    return next;
  }
  const nextProviders = { ...previousProviders, [id]: ref };
  const nextRuntimes = {
    ...previousRuntimes,
    doe: { ...previousRuntimes.doe, inference: next },
  };
  try {
    config.set('providers', nextProviders);
    config.set('runtimes', nextRuntimes);
  } catch {
    try {
      config.set('providers', previousProviders);
      config.set('runtimes', previousRuntimes);
    } catch {
      /* Preserve the original setup refusal when rollback also fails. */
    }
    await store.delete(ref.slice('file:'.length)).catch(() => {});
    throw new ConnectError('Could not save the API key.', 500);
  }
  reportConfigWrite('the DorkOS API key setup', 'providers', previousProviders, nextProviders);
  reportConfigWrite('the DorkOS API key setup', 'runtimes', previousRuntimes, nextRuntimes);
  return next;
}
