/**
 * The deps of the owner's telemetry destination doors on
 * `/api/telemetry-destinations` (DOR-5000).
 *
 * The store itself is built by the telemetry startup step, which installs it
 * as the dispatcher's destination source before anything can send, so a
 * choice like "not to dorkos.ai" holds from the first event. The capability
 * step builds the doors' deps from the same instance.
 *
 * @module startup/steps/capability-wiring/telemetry-destination-deps
 */
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { getCloudLinkManager } from '../../../services/core/auth/cloud-link.js';
import { defaultConfigPort } from '../../../services/core/auth/cloud-link/cloud-link-config.js';
import { configManager } from '../../../services/core/config-manager.js';
import { recordAudit } from '../../../services/record/audit/audit-trail.js';
import { linkCarriesTelemetryId } from '../../../services/core/auth/link-telemetry-config.js';
import { askAccountToForget } from '../../../services/core/cloud/analytics-forget.js';
import { captureCloudV1Context } from '../../../services/core/cloud/v1-client.js';
import { forgetLinkState } from '../../../services/telemetry/forget/forget-install.js';
import type { TelemetryDestinationStore } from '../../../services/telemetry/sink/destination-store.js';
import {
  DestinationTestLimiter,
  sendDestinationTest,
} from '../../../services/telemetry/sink/destination-test.js';
import { env } from '../../../env.js';
import { channelDefaultFacts } from '../../../lib/distribution/channel-default.js';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import {
  accountLinkHeldUntilNextLink,
  getOrCreateTelemetryId,
  holdAccountLinkUntilNextLink,
} from '../../../lib/identity/telemetry-id.js';
import { serverRolePolicy } from '../../compose/role-policy.js';
import { SERVER_VERSION } from '../../../lib/version.js';
import { writeAccountLinkChoice } from '../telemetry-extensions-runtimes.js';

/** Whether this server is a hub, which refuses private and loopback destinations. */
export const isHub = () => serverRolePolicy().isHub;

/**
 * The doors' deps, over the store boot built.
 *
 * @param store - The store the telemetry step installed.
 */
export function telemetryDestinationDepsFor(
  store: TelemetryDestinationStore
): Pick<
  CapabilityDeps,
  'telemetryDestinationDeps' | 'telemetryForgetDeps' | 'telemetryAccountLinkDeps'
> {
  return {
    // The account link (DOR-5723): the telemetry step writes that one leaf, for this door alone.
    telemetryAccountLinkDeps: {
      read: () => configManager.get('telemetry').linkAnalyticsToAccount,
      write: writeAccountLinkChoice,
      holdUntilNextLink: () => holdAccountLinkUntilNextLink(resolveDorkHome()),
      waitingForLink: async () =>
        getCloudLinkManager().isLinked() && (await accountLinkHeldUntilNextLink(resolveDorkHome())),
      audit: (input) => void recordAudit(input),
    },
    // "Forget this install" (DOR-5010) rides the destination doors' domain.
    telemetryForgetDeps: {
      dorkHome: resolveDorkHome(),
      linkState: () => forgetLinkState(getCloudLinkManager()),
      askAccount: (id, signal) => askAccountToForget(captureCloudV1Context(), id, signal),
      linkSendsId: linkCarriesTelemetryId,
      // A key, a kept relink proof or a kept link name: each survives only a completed link.
      hasLinkHistory: () => {
        const cloud = defaultConfigPort();
        return Boolean(
          cloud.getToken() || cloud.getPreviousLinkProof() || cloud.getKeptName().storedName
        );
      },
    },
    telemetryDestinationDeps: {
      store,
      readEnv: () => env,
      defaultOverride: () => channelDefaultFacts().operatorDefaultOff === true,
      audit: (input) => void recordAudit(input),
      sendTest: (id) =>
        sendDestinationTest(
          {
            store,
            instanceId: () => getOrCreateTelemetryId(resolveDorkHome()),
            dorkosVersion: SERVER_VERSION,
            hub: isHub,
          },
          id
        ),
      limiter: new DestinationTestLimiter(),
    },
  };
}
