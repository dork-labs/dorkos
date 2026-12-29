/**
 * Choosing what one runtime's new work runs on, as the capability the mount serves on
 * `PUT /api/cloud/credits/default` (DOR-4978): DorkOS credits, or the runtime's own sign-in. The
 * choice is recorded as the person's (ADR 261001-000811).
 *
 * - **The install's owner** (`http.callerBar: 'account-owner'`), before the input is read, in the
 *   hand route's two sentences, on the REST path and on `/invoke` alike. No MCP tool.
 * - **"Confirm it's you" to turn credits on** (`http.stepUp`, `the DorkOS account`): the mount
 *   hands the statement to `runFrontDoorWrite`, whose front-door bar refuses the network. Going
 *   back to a runtime's own sign-in answers at once, from another device too.
 * - **Bound to the account link it was asked against** (`heldState`): a relink needs a fresh ask.
 *
 * Whether the change can be made is asked in the hold's `when`, so a choice that would refuse
 * every turn is refused before anybody is asked, and again on the confirm; a refusal there uses
 * up the ask, so the person asks again.
 *
 * @module services/core/cloud/doors/credits-default-capability
 */
import { z } from 'zod';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import { runtimeDisplayName } from '@dorkos/shared/agent-runtime';
import type { CloudCreditsStatus } from '@dorkos/shared/cloud-schemas';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
} from '../../capabilities/capability-definition.js';
import { creditsKilled } from '../credits-availability.js';
import { creditsIsDefaultFor, setCreditsDefault } from '../credits-defaults.js';
import {
  creditsRuntimeViews,
  creditsStatus,
  creditsSwitchWouldInterrupt,
} from '../credits-runtimes.js';
import { cloudLinkMark, isCloudLinked } from '../v1-client.js';
import { CreditsStatusSchema } from './cloud-door-schemas.js';

/** What a credits choice says to a caller that is not the person who owns this install. */
export const CREDITS_OWNER_COPY = {
  personOnly: 'Only you can choose what runs on your DorkOS credits, from the DorkOS app.',
  ownerOnly: 'Only the owner of this DorkOS can choose what runs on DorkOS credits.',
} as const satisfies AccountOwnerCopy;

/** A choice for one runtime. */
const CreditsDefaultInputSchema = z.object({
  runtime: z.string().min(1).describe('The runtime whose default to change.'),
  useCredits: z
    .boolean()
    .describe('`true` runs new work on credits; `false` goes back to the runtime’s own sign-in.'),
});

/** A refusal in this door's own words; HTTP says the declared sentence for the code. */
function refuse(code: string, error: string, extra: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error, ...extra });
}

/** The busy sentence, with the runtime's display name. */
const busySentence = (runtime: string): string =>
  `${runtimeDisplayName(runtime)} is in the middle of a reply. Switch once it finishes.`;

/**
 * Refuse a choice that can't be made as things stand.
 *
 * A runtime is not switched in the middle of a reply the switch would end. Credits are never turned on where they can't be had, so nothing is set that
 * would refuse every turn. Going back is never refused for that.
 */
function refuseIfImpossible({
  runtime,
  useCredits,
}: z.infer<typeof CreditsDefaultInputSchema>): void {
  // A change that changes nothing is never refused.
  if (creditsIsDefaultFor(runtime) !== useCredits && creditsSwitchWouldInterrupt(runtime)) {
    refuse('CREDITS_RUNTIME_BUSY', busySentence(runtime), { runtime });
  }
  if (!useCredits) return;
  if (!creditsRuntimeViews().find((view) => view.type === runtime)?.wired)
    refuse('CREDITS_RUNTIME_UNSUPPORTED', 'That runtime can’t run on DorkOS credits yet.');
  if (creditsKilled()) refuse('CREDITS_OFF', 'DorkOS credits are off on this computer.');
  if (!isCloudLinked()) refuse('CREDITS_NOT_LINKED', 'Sign in to your DorkOS account first.');
}

/** The runtime a busy refusal names, read back for its sentence. */
const BusyPayloadSchema = z.object({ runtime: z.string().min(1) });

/** `cloud.set_default_credits`: what one runtime's new work runs on. */
export const setDefaultCreditsCapability = defineCapability({
  id: 'cloud.set_default_credits',
  title: 'Choose whether a runtime uses DorkOS credits',
  description:
    'Runs one runtime’s new work on DorkOS credits, or on its own sign-in again. Turning ' +
    'credits on waits for the owner to confirm it’s them (`428`), and is refused from the ' +
    'network, for a runtime credits don’t reach, and while credits can’t be had. Going back ' +
    'answers at once. Answers the credits view as it now stands. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own DorkOS account; no agent can call it',
  network: 'handler-rules',
  input: CreditsDefaultInputSchema,
  output: CreditsStatusSchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/cloud/credits/default',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: CREDITS_OWNER_COPY,
      stepUp: { kind: 'setting', subject: 'the DorkOS account' },
      inputRefusal: { detail: 'Name a runtime and whether to use credits.', issues: true },
    },
  },
  httpErrors: {
    400: {
      description: '`invalid_request`: no runtime or choice, or one credits don’t reach',
      says: {
        CREDITS_RUNTIME_UNSUPPORTED: {
          code: 'invalid_request',
          detail: 'That runtime can’t run on DorkOS credits yet.',
        },
      },
    },
    409: {
      description:
        '`runtime_busy`: the runtime is in the middle of a reply; `credits_off`: credits are ' +
        'switched off here; `cloud_not_linked`: this computer has no DorkOS account',
      says: {
        CREDITS_OFF: { code: 'credits_off', detail: 'DorkOS credits are off on this computer.' },
        CREDITS_NOT_LINKED: {
          code: 'cloud_not_linked',
          detail: 'Sign in to your DorkOS account first.',
        },
      },
      rebuilds: {
        CREDITS_RUNTIME_BUSY: (payload) => {
          const busy = BusyPayloadSchema.safeParse(payload);
          if (!busy.success) return undefined;
          return { status: 409, code: 'runtime_busy', detail: busySentence(busy.data.runtime) };
        },
      },
    },
    412: {
      description: '`precondition_failed`: the account link changed while the person was asked',
      says: {
        CREDITS_LINK_CHANGED: {
          code: 'precondition_failed',
          detail: 'The account link changed. Try again.',
        },
      },
    },
  },
  stepUpHold: {
    action: 'cloud.credits',
    when: (input) => {
      refuseIfImpossible(input);
      return input.useCredits;
    },
    statement: (_deps, input) => ({
      target: input.runtime,
      input,
      reason: 'Run new work on DorkOS credits.',
      heldState: cloudLinkMark(),
    }),
  },
  invoke: async (_deps, { runtime, useCredits }, context): Promise<CloudCreditsStatus> => {
    if (context.heldState !== undefined && sealHeldState(cloudLinkMark()) !== context.heldState)
      refuse('CREDITS_LINK_CHANGED', 'The account link changed. Try again.');
    setCreditsDefault(runtime, useCredits);
    return creditsStatus();
  },
});
