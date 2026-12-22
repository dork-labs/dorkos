/**
 * The `cloud.*` config the account link reads and writes, behind a seam tests
 * can replace (`CloudLinkManagerOptions.config`).
 *
 * @module services/core/auth/cloud-link/cloud-link-config
 */
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { completeAccountLink } from '../../../../lib/identity/telemetry-id.js';
import { logger, logError } from '../../../../lib/logger.js';
import type { InstanceDescriptor } from '../cloud-link-client.js';
import { configManager } from '../../config-manager.js';
import { logConfigWrite } from '../../operator/config-write.js';
import { withRemoteForNewKey, withdrawnRemoteState } from '../../remote/remote-state.js';

/** Config read/write seam over the `cloud.*` section, injectable for tests. */
export interface CloudConfigPort {
  getToken(): string | null;
  getAccountLabel(): string | null;
  /** The kept relink proof of the last dropped instance key, or `null` (also when absent). */
  getPreviousLinkProof(): string | null;
  /**
   * The name this computer was last linked under, or `null`, and whether a
   * person chose it. Kept through an unlink, so linking again keeps the name
   * the account knows it by.
   */
  getKeptName(): { storedName: string | null; storedNameChosen: boolean };
  /**
   * Store a newly issued key and the name it was linked under. A new link
   * consumes any kept relink proof (sets it `null`). `telemetryInstanceId` is
   * the id this link's own descriptor carried, if any (DOR-5745).
   */
  save(link: SavedLink): void;
  setAccountLabel(label: string | null): void;
  /**
   * Drop the instance key and account label, keeping `previousLinkProof` so
   * the next link can ask the cloud to continue this one, and the name, so it
   * continues under the same name.
   */
  clear(keep: { previousLinkProof: string | null }): void;
}

/** What a completed link stores: its key, its name, and the usage-data id it carried. */
export interface SavedLink {
  instanceToken: string;
  instanceName: string;
  instanceNameChosen: boolean;
  telemetryInstanceId?: string;
}

/**
 * The {@link SavedLink} for a key a link's descriptor earned, so the id marked
 * linked is always the one that link sent.
 *
 * @param instanceToken - The newly issued key.
 * @param descriptor - The descriptor the link was requested with.
 */
export function savedLinkFor(instanceToken: string, descriptor: InstanceDescriptor): SavedLink {
  return {
    instanceToken,
    instanceName: descriptor.name,
    instanceNameChosen: descriptor.nameChosen === true,
    telemetryInstanceId: descriptor.telemetryInstanceId,
  };
}

/** Default config port backed by the `configManager` singleton (resolved lazily). */
export function defaultConfigPort(): CloudConfigPort {
  return {
    getToken: () => configManager.get('cloud')?.instanceToken ?? null,
    getAccountLabel: () => configManager.get('cloud')?.linkedAccountLabel ?? null,
    // Configs written before the field existed carry no leaf at all; absence is `null`.
    getPreviousLinkProof: () => configManager.get('cloud')?.previousLinkProof ?? null,
    getKeptName: () => {
      const cloud = configManager.get('cloud');
      // Absent from configs written before it existed: nobody chose that name.
      return {
        storedName: cloud?.instanceName ?? null,
        storedNameChosen: cloud?.instanceNameChosen === true,
      };
    },
    save: ({ instanceToken, instanceName, instanceNameChosen, telemetryInstanceId }) => {
      const current = configManager.get('cloud');
      // `cloud.instanceToken` is registered in SENSITIVE_CONFIG_KEYS; the write
      // path mirrors how `tunnel.authtoken` is stored (whole-section set). The
      // token value is never logged — `logConfigWrite` names paths only. The
      // new link has consumed any kept relink proof, so it goes too. A key that
      // replaces another withdraws managed remote access locally, as an unlink
      // would (DOR-2086): a consent given under the old link is not this one's.
      configManager.set('cloud', {
        ...withRemoteForNewKey(current, instanceToken),
        instanceToken,
        instanceName,
        instanceNameChosen,
        previousLinkProof: null,
      });
      logConfigWrite('the account link', 'cloud', current, configManager.get('cloud'));
      // The link completed: the id it carried counts as linked now, and a yes held
      // back for it starts tying events (DOR-5723). A failed write leaves events
      // anonymous: the safe side.
      void completeAccountLink(resolveDorkHome(), telemetryInstanceId).catch((err) =>
        logger.warn('[CloudLink] Could not record the finished link for usage data', logError(err))
      );
    },
    setAccountLabel: (label) => {
      // The heartbeat reports the owning account's label; persist it so
      // `GET /api/cloud/status` and `dorkos cloud status` can show which account
      // this instance is linked to. No-op write when unchanged.
      const current = configManager.get('cloud');
      if ((current?.linkedAccountLabel ?? null) === label) return;
      configManager.set('cloud', { ...current, linkedAccountLabel: label });
      logConfigWrite('the account link', 'cloud', current, configManager.get('cloud'));
    },
    clear: ({ previousLinkProof }) => {
      const current = configManager.get('cloud');
      configManager.set('cloud', {
        instanceToken: null,
        // Kept, so a link that continues this one keeps its name (DOR-4991).
        instanceName: current.instanceName,
        instanceNameChosen: current.instanceNameChosen,
        linkedAccountLabel: null,
        previousLinkProof,
        // The person's credits choices outlive the link: a session set to
        // credits is refused while unlinked, never moved, and a relink finds
        // them as they were (ADR 261001-000811).
        credits: current.credits,
        // Unlinking withdraws managed remote access locally, in this same
        // write (DOR-2086): a managed mode goes off, and the enrolment and the
        // link it was bound to are cleared, so neither a different account's
        // link nor a relink of this one can act on a consent given under this
        // link. A BYO choice stays: the person's own ngrok needs no link. The
        // credential id and its references are kept for the best-effort Cloud
        // revoke and stored-secret cleanup that follow; with no enrolment
        // nothing can open with them. See `withdrawnRemoteState`.
        remote: withdrawnRemoteState(current.remote),
      });
      logConfigWrite('unlinking this instance', 'cloud', current, configManager.get('cloud'));
    },
  };
}
