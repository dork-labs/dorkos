/**
 * The first-run API (spec `one-minute-onboarding` §4):
 *
 * - `POST /api/onboarding/first-run` records the path picked on the Welcome
 *   screen and sets it up. It saves keys and moves the default runtime, so it
 *   sits behind the same bars as the DorkOS model setup
 *   (`routes/runtimes-doe-setup.ts`): this computer, and a person who owns the install.
 *
 * DorkBot's welcome (`POST /api/onboarding/welcome`) is a capability the mount serves, behind the
 * `account-owner` bar (`services/core/onboarding/welcome-capability.ts`, DOR-4978); these routes
 * install its deps.
 *
 * Mounted on the Hono `/api` app by `http/hono-api.ts`.
 *
 * @module routes/onboarding
 */
import path from 'node:path';
import { Hono, type Context } from 'hono';
import type { MeshCore } from '@dorkos/mesh';
import { FirstRunRequestSchema, type FirstRunRefusalCode } from '@dorkos/shared/onboarding-schemas';
import type { ProblemCode } from '@dorkos/shared/problem';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, sendProblem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { assessAccountOwner } from '../lib/http/account-owner-bar.js';
import { resolveDorkHome } from '../lib/dork-home.js';
import { logger, logError } from '../lib/logger.js';
import { configManager } from '../services/core/config-manager.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import { accountNameForDisplay } from '../services/identity/operator-profile.js';
import { isCloudLinked } from '../services/core/cloud/v1-client.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { AgentUpdateError, updateAgentManifest } from '../services/core/operator/agent-updater.js';
import {
  FirstRunError,
  applyFirstRun,
  type FirstRunDeps,
} from '../services/core/onboarding/first-run.js';
import type { WelcomeDeps } from '../services/core/onboarding/welcome.js';
import {
  OWNER_ONLY_SETUP,
  setWelcomeDeps,
} from '../services/core/onboarding/welcome-capability.js';
import { DORKBOT_AGENT_NAME } from '../services/mesh/ensure-dorkbot.js';
import { isDorkBotOn } from '../services/mesh/dorkbot/dorkbot-switch.js';
import { getRoomService } from '../services/rooms/index.js';
import { storeDoeCredential } from '../services/runtimes/connect/doe-credentials.js';
import type { PresetFetch } from '../services/runtimes/doe/presets.js';
import { isAtThisComputer, isOnEncryptedConnection } from '../services/core/auth/gate-policy.js';

/** What the routes build their deps from, per request. */
export interface OnboardingRouterDeps {
  /** The first-run writers, for one request. */
  firstRun: () => FirstRunDeps;
  /** The welcome's config, rooms and name, for one call (`welcome-capability.ts`). */
  welcome: () => WelcomeDeps;
}

/**
 * The person bar, then the owner bar: the 403 with the sentence, or `undefined`. The same
 * decision and words as the welcome's `account-owner` bar (`lib/http/account-owner-bar.ts`).
 */
function refuseUnlessOwner(c: Context<ApiEnv>): Response | undefined {
  const refused = assessAccountOwner(honoRequestFacts(c), OWNER_ONLY_SETUP);
  return refused ? sendProblem(c, refused) : undefined;
}

/**
 * The problem code for each first-run refusal. The sentence is the service's
 * own: each is written there, never an upstream service's text.
 */
const FIRST_RUN_PROBLEM: Record<FirstRunRefusalCode, ProblemCode> = {
  onboarding_complete: 'already_resolved',
  invalid_key: 'invalid_request',
  invalid_setup: 'invalid_request',
  models_unreachable: 'upstream_unavailable',
};

/** Answer a first-run refusal as a problem document. */
function firstRunProblem(c: Context<ApiEnv>, error: FirstRunError): Response {
  return problem(c, FIRST_RUN_PROBLEM[error.code], { detail: error.message });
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
export function productionOnboardingDeps(
  meshCore: () => MeshCore | undefined
): OnboardingRouterDeps {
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
 * Build the first-run route, and install the welcome capability's deps.
 *
 * @param deps - Where each request's writers come from.
 * @returns The routes, to mount at `/api/onboarding`.
 */
export function createOnboardingRoutes(deps: OnboardingRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  // The welcome is served by the capability mount; until this runs it says #team isn't ready.
  setWelcomeDeps(deps.welcome);

  router.post('/first-run', async (c) => {
    // Where the owner is changes nothing over an encrypted connection (DOR-3172).
    const facts = honoRequestFacts(c);
    if (!isAtThisComputer(facts) && !isOnEncryptedConnection(facts)) {
      return problem(c, 'operator_only', { detail: 'Setup is only available on this computer.' });
    }
    const refused = refuseUnlessOwner(c);
    if (refused) return refused;
    const parsed = FirstRunRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return problem(c, 'invalid_request', { detail: 'Choose how your agents run.' });
    }
    try {
      return c.json(await applyFirstRun(parsed.data, deps.firstRun()));
    } catch (error) {
      if (error instanceof FirstRunError) return firstRunProblem(c, error);
      logger.warn('[Onboarding] first-run setup failed', logError(error));
      return problem(c, 'internal_error', { detail: 'Couldn’t finish setup. Try again.' });
    }
  });

  return router;
}
