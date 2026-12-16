/**
 * The hub's ledger of saved secrets: one line per secret write, kind,
 * provider and time only, never a name or a value. A hub lists it after
 * signing everyone out, so the owner can be told what to rotate
 * (`services/core/hub/secret-writes.ts`); almost no secret store keeps a
 * written-at time of its own.
 *
 * Written on a hub only, owner-readable (`0600`) under the data directory,
 * newest {@link SECRET_WRITE_LEDGER_MAX} lines kept. An append never throws:
 * a failure is logged and the write it records goes ahead, since the hub also
 * lists every secret it still holds.
 *
 * @module lib/secret-store/secret-write-ledger
 */
import fs from 'node:fs';
import path from 'node:path';

import type {
  HubSecretSettingKind,
  HubSecretSettingProvider,
  HubSecretSettingWritten,
} from '@dork-labs/cloud-api';
import { z } from 'zod';

import { logger } from '../logger.js';
import { currentServerRole } from '../server-role.js';

/** The ledger's folder and file under the data directory. */
const FOLDER = 'hub';
const FILE = 'secret-writes.json';

/**
 * Most lines the ledger keeps; the oldest go first.
 *
 * @internal Exported for testing.
 */
export const SECRET_WRITE_LEDGER_MAX = 2_000;

/** A secret's kind and who it is for: all the ledger and the list ever name. */
export interface SecretPair {
  kind: HubSecretSettingKind;
  provider: HubSecretSettingProvider;
}

const LedgerSchema = z.array(
  z.object({ kind: z.string(), provider: z.string(), writtenAt: z.string().datetime() })
);

function ledgerPath(dorkHome: string): string {
  return path.join(dorkHome, FOLDER, FILE);
}

/**
 * The ledger's lines, oldest first; none when it is missing. A damaged ledger
 * is logged and read as empty rather than block the hub for good: the hub
 * still lists every secret it holds.
 *
 * @param dorkHome - The data directory.
 */
export function readSecretWriteLedger(dorkHome: string): HubSecretSettingWritten[] {
  let text: string;
  try {
    text = fs.readFileSync(ledgerPath(dorkHome), 'utf8');
  } catch {
    return [];
  }
  try {
    const parsed = LedgerSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data as HubSecretSettingWritten[];
  } catch {
    // Not JSON: read as empty, below.
  }
  logger.warn('[Hub] The saved-secret ledger could not be read; listing held secrets only');
  return [];
}

/**
 * Note that a secret was just saved. On a hub only; anywhere else, and for a
 * `null` pair (a key DorkOS made itself), it does nothing. Never throws.
 *
 * @param pair - What kind of secret, and who it is for.
 * @param dorkHome - The data directory.
 * @param now - The clock, for tests.
 */
export function recordSecretWrite(
  pair: SecretPair | null,
  dorkHome: string,
  now: () => Date = () => new Date()
): void {
  if (!pair || currentServerRole() !== 'hub') return;
  try {
    const lines = readSecretWriteLedger(dorkHome);
    lines.push({ ...pair, writtenAt: now().toISOString() });
    fs.mkdirSync(path.join(dorkHome, FOLDER), { recursive: true, mode: 0o700 });
    const file = ledgerPath(dorkHome);
    const partial = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify(lines.slice(-SECRET_WRITE_LEDGER_MAX)), {
      mode: 0o600,
    });
    fs.renameSync(partial, file);
  } catch (err) {
    logger.warn('[Hub] Could not note a saved secret; the next sign-out still lists it', {
      kind: pair.kind,
      provider: pair.provider,
      error: err instanceof Error ? err.message : 'unknown',
    });
  }
}

/** A relay adapter's secret field, by its name, and what it is. */
const RELAY_ADAPTER_FIELDS: Record<string, SecretPair> = {
  token: { kind: 'bot-token', provider: 'telegram' },
  webhookSecret: { kind: 'webhook-secret', provider: 'telegram' },
  botToken: { kind: 'bot-token', provider: 'slack' },
  appToken: { kind: 'bot-token', provider: 'slack' },
  signingSecret: { kind: 'webhook-secret', provider: 'slack' },
};

/** Model providers the contract names; any other provider key is a custom endpoint. */
const MODEL_PROVIDERS = new Set(['anthropic', 'openai', 'openrouter']);

/**
 * What a secret in one of the encrypted stores is, from the store and the
 * key's name; `null` for a key DorkOS made for itself (a community token, an
 * approvals record, a generated key ring), which the owner never saved.
 *
 * Every other store is an extension's own (`extension-secret`). In the shared
 * `runtime-credentials` store, a name this does not know is read as a model
 * key for an address the owner typed: listed, never dropped.
 *
 * @param storeId - The store's id (its file name without `.json`).
 * @param key - The secret's name in that store.
 */
export function secretPairFor(storeId: string, key: string): SecretPair | null {
  if (storeId === 'mcp-oauth') return { kind: 'mcp-secret', provider: 'mcp' };
  if (storeId !== 'runtime-credentials') {
    return { kind: 'extension-secret', provider: 'extension' };
  }
  if (key.startsWith('community:') || key.startsWith('relay-adapter-approved:')) return null;
  if (key.startsWith('connector-events-')) {
    return key.endsWith('-webhook') ? { kind: 'webhook-secret', provider: 'composio' } : null;
  }
  if (key === 'composio-api-key') return { kind: 'connector-token', provider: 'composio' };
  if (key === 'nango-secret-key') return { kind: 'connector-token', provider: 'nango' };
  if (key.startsWith('global-mcp-')) return { kind: 'mcp-secret', provider: 'mcp' };
  if (key.startsWith('telemetry-destination:')) {
    return { kind: 'telemetry-key', provider: key.endsWith(':key') ? 'posthog' : 'otlp' };
  }
  // Remote access's own keys (`services/core/remote/remote-credentials.ts`
  // alone spells their names): a tunnel token.
  if (key.startsWith('remote-')) return { kind: 'access-token', provider: 'tunnel' };
  const relay = /^relay-adapter[:-][^:]+[:-](.+)$/.exec(key)?.[1];
  if (relay !== undefined) {
    return RELAY_ADAPTER_FIELDS[relay] ?? { kind: 'webhook-secret', provider: 'webhook' };
  }
  if (MODEL_PROVIDERS.has(key)) {
    return { kind: 'provider-key', provider: key as HubSecretSettingProvider };
  }
  return { kind: 'provider-key', provider: 'custom-endpoint' };
}
