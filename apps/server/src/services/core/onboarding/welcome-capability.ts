/**
 * DorkBot's first-run welcome as the capability the mount serves on `POST /api/onboarding/welcome`
 * (DOR-4978): the same answer and refusals the hand route had.
 *
 * **The install's owner only** (`http.callerBar: 'account-owner'`, `lib/http/account-owner-bar.ts`):
 * the one decision the hand route ran (`refuseUnlessAccountOwner`), answered `403 person_only` or
 * `403 owner_only` with "Only the owner can set up DorkOS.", before the input is read, on the REST
 * path and on `/invoke` alike. Below the mount a call has no pass and is refused `person_only`.
 * There is no MCP tool. With login off a program on this computer that sends no agent header
 * passes, as it passed the hand route (DOR-505).
 *
 * **No place check**, as on the hand route: the owner signed in on another device may post it
 * (`handler-rules`, with no rule of its own, `http/hand-routes/network-reach.baseline.json`).
 *
 * @module services/core/onboarding/welcome-capability
 */
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import { DORKBOT_OFF_MESSAGE } from '@dorkos/shared/dorkbot-templates';
import { OnboardingWelcomeResultSchema } from '@dorkos/shared/onboarding-schemas';
import { z } from 'zod';

import { logError, logger } from '../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { FirstRunError } from './first-run.js';
import {
  WelcomeDorkBotOffError,
  WelcomeUnavailableError,
  postFirstRunWelcome,
  type WelcomeDeps,
} from './welcome.js';

/** The welcome's tool codes, each with the hand route's problem code and sentence. */
export const ONBOARDING_TOOL_REFUSALS = {
  ONBOARDING_FINISHED: { code: 'already_resolved', detail: 'Setup is already finished.' },
  WELCOME_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: '#team or DorkBot isn’t ready yet. Try again.',
  },
  WELCOME_FAILED: { code: 'internal_error', detail: 'Couldn’t post DorkBot’s welcome. Try again.' },
  DORKBOT_OFF: { code: 'conflict', detail: DORKBOT_OFF_MESSAGE },
} as const;

type WelcomeRefusal = keyof typeof ONBOARDING_TOOL_REFUSALS;

/** A refusal from the fixed table above. */
function refuse(code: WelcomeRefusal): never {
  throw new CapabilityToolError({ code, error: ONBOARDING_TOOL_REFUSALS[code].detail });
}

/** What both of the bar's refusals say, as the hand route said them; first-run says it too. */
export const OWNER_ONLY_SETUP: AccountOwnerCopy = {
  personOnly: 'Only the owner can set up DorkOS.',
  ownerOnly: 'Only the owner can set up DorkOS.',
};

/**
 * The welcome, posting with the deps it is handed for each call.
 *
 * @param welcome - The config, rooms and name for one call: the running server's, installed by
 *   the onboarding routes ({@link setWelcomeDeps}), or a test's.
 * @returns The domain, served on `/api/onboarding/welcome`.
 * @internal Exported for testing.
 */
export function createOnboardingDomain(
  welcome: () => WelcomeDeps | Promise<WelcomeDeps>
): CapabilityDomain {
  const postWelcome = defineCapability({
    id: 'onboarding.post_welcome',
    title: 'Post DorkBot’s first-run welcome',
    description:
      'Posts DorkBot’s welcome into #team as DorkBot, once, without starting any agent turn or ' +
      'notification (and never to a chat bridge), keeps its entry id in ' +
      '`onboarding.welcomeEntryId`, and answers with it. A later call answers with the same ' +
      'entry while #team still holds it, and posts nothing. Only the owner of this DorkOS.',
    tier: 'act',
    area: null,
    areaNote: 'the owner’s own first-run welcome; agents never post it',
    input: z.object({}),
    output: OnboardingWelcomeResultSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/onboarding/welcome',
        audience: 'person',
        callerBar: 'account-owner',
        accountOwnerCopy: OWNER_ONLY_SETUP,
      },
    },
    network: 'handler-rules',
    httpErrors: {
      409: {
        description:
          '`already_resolved`: the first run finished or was dismissed. `conflict`: DorkBot is ' +
          'off on this server and has no seat in #team.',
      },
      503: { description: '`temporarily_unavailable`: #team, or DorkBot in it, is not ready yet.' },
    },
    invoke: async () => {
      try {
        return postFirstRunWelcome(await welcome());
      } catch (error) {
        if (error instanceof FirstRunError) refuse('ONBOARDING_FINISHED');
        if (error instanceof WelcomeUnavailableError) refuse('WELCOME_UNAVAILABLE');
        if (error instanceof WelcomeDorkBotOffError) refuse('DORKBOT_OFF');
        logger.warn('[Onboarding] welcome failed', logError(error));
        refuse('WELCOME_FAILED');
      }
    },
  });
  return { name: 'onboarding', capabilities: [postWelcome] };
}

/** The running server's deps, installed by the onboarding routes (`routes/onboarding.ts`). */
let wired: (() => WelcomeDeps) | undefined;

/**
 * Install the running server's deps for the welcome, or clear them.
 *
 * @param next - The config, rooms and name for one call; `undefined` clears them.
 */
export function setWelcomeDeps(next: (() => WelcomeDeps) | undefined): void {
  wired = next;
}

/**
 * The welcome on the running server. Until the onboarding routes install its deps it answers that
 * #team is not ready yet, as the hand route did before the rooms started.
 */
export const onboardingDomain: CapabilityDomain = createOnboardingDomain(() => {
  if (!wired) throw new WelcomeUnavailableError('#team is not ready yet. Try again.');
  return wired();
});
