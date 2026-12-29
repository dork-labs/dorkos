/**
 * What the first-run API runs with (spec `one-minute-onboarding` §4). Both doors are capabilities
 * the mount serves, behind the `account-owner` bar (DOR-4978): `POST /api/onboarding/first-run`
 * (`services/core/onboarding/first-run-capability.ts`), which also asks that the owner is at this
 * computer or on an encrypted connection, and `POST /api/onboarding/welcome`
 * (`services/core/onboarding/welcome-capability.ts`). This file hands them the running server's
 * config, writers and rooms; `http/hono-api.ts` installs them.
 *
 * @module routes/onboarding
 */
import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import { resolveDorkHome } from '../lib/dork-home.js';
import { logger } from '../lib/logger.js';
import { configManager } from '../services/core/config-manager.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import { accountNameForDisplay } from '../services/identity/operator-profile.js';
import { isCloudLinked } from '../services/core/cloud/v1-client.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { AgentUpdateError, updateAgentManifest } from '../services/core/operator/agent-updater.js';
import type { FirstRunDeps } from '../services/core/onboarding/first-run.js';
import { setFirstRunDeps } from '../services/core/onboarding/first-run-capability.js';
import type { WelcomeDeps } from '../services/core/onboarding/welcome.js';
import { setWelcomeDeps } from '../services/core/onboarding/welcome-capability.js';
import { DORKBOT_AGENT_NAME } from '../services/mesh/ensure-dorkbot.js';
import { isDorkBotOn } from '../lib/dorkbot/dorkbot-switch.js';
import { getRoomService } from '../services/rooms/index.js';
import { storeDoeCredential } from '../services/runtimes/connect/doe-credentials.js';
import type { PresetFetch } from '../services/runtimes/doe/presets.js';

/** What the two doors build their deps from, per call. */
interface OnboardingDeps {
  /** The first-run writers, for one call (`first-run-capability.ts`). */
  firstRun: () => FirstRunDeps;
  /** The welcome's config, rooms and name, for one call (`welcome-capability.ts`). */
  welcome: () => WelcomeDeps;
}

/** DorkBot's directory. */
function dorkbotPath(): string {
  return path.join(resolveDorkHome(), 'agents', DORKBOT_AGENT_NAME);
}

/**
 * The production deps: the config, the mesh write-through and the rooms.
 *
 * @param meshCore - The agent registry, read per request; `undefined` while the
 *   mesh is not running, and DorkBot's manifest is then written without its
 *   registry sync.
 */
export function productionOnboardingDeps(meshCore: () => MeshCore | undefined): OnboardingDeps {
  return {
    firstRun: () => ({
      config: configManager,
      setDorkBotRuntime: async (runtime) => {
        try {
          await updateAgentManifest({
            agentPath: dorkbotPath(),
            body: { runtime },
            meshCore: meshCore(),
          });
        } catch (error) {
          // An install without DorkBot, or a default no agent can name, still
          // gets its default runtime moved; DorkBot keeps the runtime it has.
          const skippable =
            error instanceof AgentUpdateError && ['NOT_FOUND', 'VALIDATION'].includes(error.code);
          if (!skippable) throw error;
          logger.warn('[Onboarding] DorkBot was left on its runtime', { code: error.code });
        }
      },
      storeCredential: (inference, secret) => storeDoeCredential(inference, secret),
      fetch: ((url, init) => fetch(url, init)) satisfies PresetFetch,
      linked: isCloudLinked,
      isRuntime: (type) => runtimeRegistry.has(type),
    }),
    welcome: () => ({
      config: configManager,
      rooms: getRoomService(),
      dorkbotPath: dorkbotPath(),
      dorkBotOn: () => isDorkBotOn(),
      // An account name that is only the email is no name to greet (DOR-2964).
      personName: () => {
        const owner = readOwnerAccount();
        const account = owner ? getUserById(owner.id) : null;
        return (
          configManager.get('profile').displayName ??
          accountNameForDisplay(account?.name, account?.email)
        );
      },
    }),
  };
}

/**
 * Hand both doors what they run with. Until this runs a pick is refused as a failure and the welcome
 * says #team isn't ready.
 *
 * @param deps - Where each call's writers come from.
 */
export function installOnboarding(deps: OnboardingDeps): void {
  setFirstRunDeps(deps.firstRun);
  setWelcomeDeps(deps.welcome);
}
