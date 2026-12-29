/**
 * Changing what the owner decides about one connected space (`space-owner-setting-capabilities.ts`
 * reads them): who may wake their agents there, where any post does, and what teammates' turns may
 * cost (DOR-4978).
 *
 * Letting more in, or letting it cost more, waits for the owner to confirm it's them (DOR-4355);
 * narrowing any of them saves at once. Each hold compares with the setting as this server keeps it
 * now, for the owner the `space-owner` bar resolved, and refuses when it can't tell either.
 *
 * @module services/communities/doors/space-owner-setting-writes
 */
import { z } from 'zod';
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';
import { CommunityRefSchema, type CommunityRef } from '@dorkos/shared/community-adapter';
import {
  CommunityAnswerInSchema,
  CommunityWakeAgentsFromSchema,
} from '@dorkos/shared/community-connections';
import {
  CommunityTeammateSpendLimitRequestSchema,
  CommunityTeammateSpendSchema,
} from '@dorkos/shared/community-teammates';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { HoldCall } from '../../core/capabilities/index.js';
import { AnswerInChangedError } from '../remote/wake/answer-in-store.js';
import { connectionNotFoundProblem } from './connection-problem.js';
import { OWNER_NOTE, spaceRefField, spaceTargetOf, type SpaceTarget } from './space-doors.js';
import {
  CONNECTION_SETTING_ERRORS,
  SAVED_SETTING_ERRORS,
  SETTING_OWNER_ONLY,
  SavedAnswerInSchema,
  WAKE_SETTING_ERRORS,
  connectionSettingDoor,
  readTeammateSpend,
  savedSettingError,
  spaceOwnerSettingsOf,
  withConnectionProblems,
  withSavedSetting,
} from './space-owner-settings.js';
import { spaceProblemError } from './space-problem-refusal.js';

/** What every one of these declares the same. */
const OWNERS = { area: null, areaNote: OWNER_NOTE, tier: 'act' } as const;

/**
 * Whose setting a hold compares with: the owner the bar resolved (`readsOwner`), and the connection
 * the call names. With no owner the call is refused, never let by.
 */
function heldTargetOf(call: HoldCall, named: string): SpaceTarget {
  if (call.spaceOwner === undefined) {
    throw new CapabilityToolError({ error: PERSON_ONLY_MESSAGE, code: PERSON_ONLY_CODE });
  }
  const ref = CommunityRefSchema.safeParse(named);
  if (!ref.success) throw spaceProblemError(connectionNotFoundProblem());
  return { owner: call.spaceOwner, ref: ref.data };
}

/** The channels a save adds to the ones kept now. */
async function addedChannels(
  deps: CapabilityDeps,
  { ref, owner }: SpaceTarget,
  answerIn: readonly string[]
): Promise<string[]> {
  return withSavedSetting('ANSWER_IN_FAILED', async () => {
    const kept = await spaceOwnerSettingsOf(deps).wakePolicy().getAnswerIn(ref, owner);
    return answerIn.filter((name) => !kept.includes(name));
  });
}

/** Save where agents answer. A save nobody confirmed lands only if it still adds no channel. */
async function saveAnswerIn(
  deps: CapabilityDeps,
  target: { ref: CommunityRef; owner: string },
  answerIn: string[],
  confirmed: boolean
): Promise<void> {
  const addsNothing = (kept: readonly string[]) => answerIn.every((name) => kept.includes(name));
  try {
    await spaceOwnerSettingsOf(deps)
      .wakePolicy()
      .setAnswerIn(target.ref, target.owner, answerIn, confirmed ? undefined : addsNothing);
  } catch (error) {
    if (!(error instanceof AnswerInChangedError)) throw error;
    throw new CapabilityToolError({ code: 'ANSWER_IN_CHANGED', error: ANSWER_IN_CHANGED });
  }
}

const ANSWER_IN_CHANGED = 'Where your agents answer changed meanwhile. Try again.';

/** The three changes, part of the `spaces` domain. */
export const spaceOwnerSettingWrites = [
  defineCapability({
    ...OWNERS,
    id: 'spaces.set_wake_agents_from',
    title: 'Choose who in a space can wake your agents',
    description:
      '`members` lets anyone in the space wake one of your agents by mentioning it, and waits for ' +
      'you to confirm it’s you (`428`). `me` lets only your own account, and saves at once.' +
      SETTING_OWNER_ONLY,
    network: 'handler-rules',
    input: z.strictObject({ ref: spaceRefField, ...CommunityWakeAgentsFromSchema.shape }),
    output: CommunityWakeAgentsFromSchema,
    surfaces: {
      http: {
        ...connectionSettingDoor('put', '/wake-agents-from'),
        stepUp: { kind: 'setting', subject: 'who can wake your agents' },
        inputRefusal: { detail: 'Choose who can wake your agents: me or members.', issues: true },
      },
    },
    httpErrors: WAKE_SETTING_ERRORS,
    stepUpHold: {
      action: 'community.wake',
      readsOwner: true,
      when: async ({ ref: named, wakeAgentsFrom }, deps, call) => {
        const { ref, owner } = heldTargetOf(call, named);
        if (wakeAgentsFrom === 'me') return false;
        const now = await withConnectionProblems(() =>
          spaceOwnerSettingsOf(deps).wakePolicy().get(ref, owner)
        );
        return now !== 'members';
      },
      statement: (_deps, { ref, wakeAgentsFrom }) => ({
        target: ref,
        input: { wakeAgentsFrom },
        reason: 'Let members of this space wake your agents.',
      }),
    },
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      const { wakeAgentsFrom } = input;
      return withConnectionProblems(async () => {
        await spaceOwnerSettingsOf(deps).wakePolicy().set(ref, owner, wakeAgentsFrom);
        return { wakeAgentsFrom };
      });
    },
  }),
  defineCapability({
    ...OWNERS,
    id: 'spaces.set_answer_in',
    title: 'Choose where your agents answer without a mention',
    description:
      'Replaces the channels where any person’s new post wakes your agents without a mention. ' +
      'Adding a channel waits for you to confirm it’s you (`428`); taking channels away saves at ' +
      'once.' +
      SETTING_OWNER_ONLY,
    network: 'handler-rules',
    input: z.strictObject({ ref: spaceRefField, ...CommunityAnswerInSchema.shape }),
    output: SavedAnswerInSchema,
    surfaces: {
      http: {
        ...connectionSettingDoor('put', '/answer-in'),
        stepUp: { kind: 'setting', subject: 'who can wake your agents' },
        inputRefusal: {
          detail: 'List up to 20 channel names, like help or welcome.',
          issues: true,
        },
      },
    },
    httpErrors: {
      ...SAVED_SETTING_ERRORS,
      412: {
        description:
          `${CONNECTION_SETTING_ERRORS[412].description}. Or \`precondition_failed\`: the channels ` +
          'changed while this was saving. Try again',
        says: { ANSWER_IN_CHANGED: { code: 'precondition_failed', detail: ANSWER_IN_CHANGED } },
      },
      500: savedSettingError(
        'ANSWER_IN_FAILED',
        '`internal_error`: the setting could not be saved'
      ),
    },
    stepUpHold: {
      action: 'community.wake',
      readsOwner: true,
      when: async ({ ref, answerIn }, deps, call) =>
        (await addedChannels(deps, heldTargetOf(call, ref), answerIn)).length > 0,
      statement: async (deps, { ref, answerIn }, call) => {
        const added = await addedChannels(deps, heldTargetOf(call, ref), answerIn);
        return {
          target: ref,
          input: { answerIn },
          reason:
            added.length === 1
              ? `Let any post in #${added[0]} wake your agents.`
              : `Let any post in ${added.length} more channels wake your agents.`,
        };
      },
    },
    invoke: async (deps, input, context) => {
      const target = spaceTargetOf(context.personBar, input.ref);
      const { answerIn } = input;
      return withSavedSetting('ANSWER_IN_FAILED', async () => {
        await saveAnswerIn(deps, target, answerIn, Boolean(context.personConfirmedIt));
        return { answerIn };
      });
    },
  }),
  defineCapability({
    ...OWNERS,
    id: 'spaces.set_teammate_spend',
    title: 'Limit what teammates’ turns may cost you',
    description:
      'Sets the monthly limit in US dollars on what turns your teammates start in the space may ' +
      'cost you; `null` means no limit. Raising or removing it waits for you to confirm it’s you ' +
      '(`428`); lowering it, or setting a first one, saves at once. Refused from the network.' +
      SETTING_OWNER_ONLY,
    input: z.strictObject({
      ref: spaceRefField,
      ...CommunityTeammateSpendLimitRequestSchema.shape,
    }),
    output: CommunityTeammateSpendSchema,
    surfaces: {
      http: {
        ...connectionSettingDoor('put', '/teammate-spend'),
        stepUp: { kind: 'setting', subject: 'what teammates’ turns may cost' },
        inputRefusal: { detail: 'Enter a monthly limit of at least $0.01, or none.', issues: true },
      },
    },
    httpErrors: {
      ...SAVED_SETTING_ERRORS,
      500: savedSettingError(
        'TEAMMATE_LIMIT_FAILED',
        '`internal_error`: the limit could not be saved'
      ),
    },
    stepUpHold: {
      action: 'community.teammate-spend',
      readsOwner: true,
      when: async ({ ref: named, monthlyLimitUsd: next }, deps, call) => {
        const { ref, owner } = heldTargetOf(call, named);
        const { monthlyLimitUsd: now } = await withSavedSetting('TEAMMATE_LIMIT_FAILED', () =>
          spaceOwnerSettingsOf(deps).teammateSpend().summary(ref, owner)
        );
        // No limit is the most a teammate's turns may cost, so removing one is a raise. Only a
        // limit known to be no higher than the one kept now goes through unasked.
        return now !== null && !(next !== null && next <= now);
      },
      statement: (_deps, { ref, monthlyLimitUsd }) => ({
        target: ref,
        input: { monthlyLimitUsd },
        reason:
          monthlyLimitUsd === null
            ? 'Remove the monthly limit on teammates’ turns in this space.'
            : `Raise the monthly limit on teammates’ turns in this space to $${monthlyLimitUsd}.`,
      }),
    },
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSavedSetting('TEAMMATE_LIMIT_FAILED', async () => {
        await spaceOwnerSettingsOf(deps)
          .teammateSpend()
          .setLimit(ref, owner, input.monthlyLimitUsd);
        return readTeammateSpend(deps, ref, owner);
      });
    },
  }),
];
