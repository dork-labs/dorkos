/**
 * The live wiring for a hub signing everyone out
 * (`services/core/hub/hub-sessions-end.ts`): the steps that reach the relay,
 * the link codes and the audit trail, the places the hub holds secrets in,
 * and the ledger line for a secret saved in `config.json`. Composed here,
 * where every domain may be reached, so the hub's own code depends on none.
 *
 * @module startup/hub/hub-sessions-end
 */
import path from 'node:path';

import { SENSITIVE_CONFIG_KEYS } from '@dorkos/shared/config-schema';
import type { DbTransaction } from '@dorkos/db';

import { readAuthDb } from '../../services/core/auth/index.js';
import { clearLegacyMcpKey } from '../../services/core/auth/seed-legacy-mcp-key.js';
import {
  endSession,
  noteAllSessionsEnded,
} from '../../services/core/auth/sessions/live-connections.js';
import { configManager } from '../../services/core/config-manager.js';
import type { HubSessionsEndDeps } from '../../services/core/hub/hub-assignment-sync.js';
import {
  applyHubSessionsEnd,
  databaseSessionsEndSteps,
  readAppliedHubSessionsEnd,
  type HubSessionsEndCounts,
  type HubSessionsEndRequest,
  type HubSessionsEndSteps,
} from '../../services/core/hub/hub-sessions-end.js';
import {
  encryptedStoresSource,
  secretSettingsWrittenSince,
  storeChangedAt,
  type HeldSecretSource,
} from '../../services/core/hub/secret-writes.js';
import { setBrowserDeviceGeneration } from '../../services/core/hub-relay/browser-device.js';
import { endRelaySecrets } from '../../services/core/hub-relay/computer-store.js';
import { forwardingRuntimes } from '../../services/core/hub-relay/forwarding-runtime/index.js';
import { dropComputerConnection } from '../../services/core/hub-relay/hub-relay-registry.js';
import { hubLinkCodes } from '../../services/core/hub-relay/link-codes.js';
import { appendAuditRow } from '../../services/record/audit/audit-append.js';
import { recordSecretWrite, type SecretPair } from '../../lib/secret-store/secret-write-ledger.js';

/**
 * What each secret the owner keeps in `config.json` is. The cloud link's own
 * tokens are left out: DorkOS makes them, and the owner has nothing to rotate.
 */
const CONFIG_SECRETS: Partial<Record<(typeof SENSITIVE_CONFIG_KEYS)[number], SecretPair>> = {
  'tunnel.authtoken': { kind: 'access-token', provider: 'tunnel' },
  'tunnel.auth': { kind: 'access-token', provider: 'tunnel' },
  'mcp.apiKey': { kind: 'access-token', provider: 'dorkos' },
};

/** The `config.json` secrets the owner saved, with what each is. */
const OWNER_CONFIG_SECRETS = Object.entries(CONFIG_SECRETS) as [string, SecretPair][];

/** Whether a config value holds a secret: set, and not empty. */
function isSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** The secrets set in `config.json` now, stamped with the file's last change. */
const configSource: HeldSecretSource = {
  name: 'config.json',
  held: async (dorkHome) => {
    const changedAt = storeChangedAt(path.join(dorkHome, 'config.json'));
    if (changedAt === null) return [];
    return OWNER_CONFIG_SECRETS.filter(([key]) => isSet(configManager.getDot(key))).map(
      ([, pair]) => ({ ...pair, storeChangedAt: changedAt })
    );
  },
};

/** Every place a live hub holds secrets in. */
const liveHeldSecretSources: readonly HeldSecretSource[] = [encryptedStoresSource, configSource];

/**
 * Note every secret saved in `config.json` in the hub's ledger, as it is
 * written. Call once at boot, on a hub.
 *
 * @param dorkHome - The data directory.
 * @returns Stop noting.
 */
export function noteConfigSecretWrites(dorkHome: string): () => void {
  return configManager.onChange((change) => {
    for (const [key, pair] of OWNER_CONFIG_SECRETS) {
      const touched = change.paths.some((p) => key === p || key.startsWith(`${p}.`));
      if (touched && isSet(configManager.getDot(key))) recordSecretWrite(pair, dorkHome);
    }
  });
}

/** The audit row: who asked, the counter, the assignment, and counts only. */
function recordSessionsEndAudit(
  tx: DbTransaction,
  request: HubSessionsEndRequest,
  counts: HubSessionsEndCounts
): void {
  appendAuditRow(tx, {
    actor: { accountId: 'dorkos-cloud', kind: 'external', name: 'DorkOS Cloud' },
    source: { surface: 'system' },
    action: 'hub.sessions_end.applied',
    operation: 'auth',
    target: { type: 'hub', id: 'hub', name: `Sign-out ${request.epoch}` },
    outcome: 'ok',
    reason: `assignment ${request.assignmentId}`,
    summary:
      `DorkOS Cloud signed everyone out (counter ${request.epoch}): ` +
      `${counts.sessions} sign-ins, ${counts.apiKeys} API keys, ` +
      `${counts.computersToRekey} computers to re-key, ${counts.computersDropped} computers to link again, ` +
      `${counts.linkCodes} link codes.`,
    visibility: 'space',
  });
}

/**
 * Every step a live hub runs to sign everyone out.
 *
 * @param dorkHome - The data directory the computer store lives in.
 * @internal Exported for testing.
 */
export function liveHubSessionsEndSteps(dorkHome: string): HubSessionsEndSteps {
  return {
    ...databaseSessionsEndSteps,
    listSecrets: (since) => secretSettingsWrittenSince(dorkHome, since, liveHeldSecretSources),
    // A key from before per-user keys, still in `config.json` if it was never
    // moved into the key table: the gate would take it, so clear it.
    clearKeptCredentials: () => void clearLegacyMcpKey('a hub signing everyone out'),
    endRelaySecrets: (since) => endRelaySecrets(since, dorkHome),
    closeComputer: (computerId, forgotten) => {
      dropComputerConnection(computerId);
      if (forgotten) forwardingRuntimes.forget(computerId);
    },
    voidLinkCodes: () => hubLinkCodes.voidAll(),
    recordAudit: recordSessionsEndAudit,
    committed: (endedSessionIds, epoch) => {
      setBrowserDeviceGeneration(epoch);
      noteAllSessionsEnded();
      for (const id of endedSessionIds) endSession(id);
    },
  };
}

/** The database sign-in lives in; a sync before it is ready fails and retries. */
function authDb(): NonNullable<ReturnType<typeof readAuthDb>> {
  const db = readAuthDb();
  if (!db) throw new Error('Sign-in is not ready yet.');
  return db;
}

/**
 * What the hub's assignment sync needs to sign everyone out, wired live. Each
 * read of the applied counter also hands it to what reads it from memory
 * (browser device ids), so it is right from the first sync on, before the
 * hub serves anyone.
 *
 * @param dorkHome - The data directory.
 */
export function liveHubSessionsEndDeps(dorkHome: string): HubSessionsEndDeps {
  const steps = liveHubSessionsEndSteps(dorkHome);
  return {
    applied: () => {
      const applied = readAppliedHubSessionsEnd(authDb());
      setBrowserDeviceGeneration(applied.epoch);
      return applied;
    },
    apply: async (request) => void (await applyHubSessionsEnd(authDb(), request, steps)),
  };
}
