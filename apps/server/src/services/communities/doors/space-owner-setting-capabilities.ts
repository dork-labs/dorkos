/**
 * What the owner decides about one connected space, as the capabilities the mount serves under
 * `/api/community-connections/{ref}` (DOR-4978):
 *
 * - who may wake their agents there (spec `official-community-space` D9), and where any person's
 *   post wakes them without a mention (D11);
 * - what teammates' turns there may cost them a month (DOR-2956);
 * - whether the app can manage the space (DOR-3005).
 *
 * The owner's own, like the connection itself: every agent is refused, on the path and by id.
 * Changing the first three: `space-owner-setting-writes.ts`.
 *
 * @module services/communities/doors/space-owner-setting-capabilities
 */
import { z } from 'zod';
import { CommunityConnectionAdministerSchema } from '@dorkos/shared/community-administer';
import { CommunityWakeAgentsFromStateSchema } from '@dorkos/shared/community-connections';
import { CommunityTeammateSpendSchema } from '@dorkos/shared/community-teammates';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { OWNER_NOTE, spaceRefField, spaceTargetOf } from './space-doors.js';
import {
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

const RefInputSchema = z.object({ ref: spaceRefField });

/** What every one of these declares the same. */
const OWNERS = { area: null, areaNote: OWNER_NOTE } as const;

/** The owner's settings for one space, part of the `spaces` domain. */
export const spaceOwnerSettingCapabilities = [
  defineCapability({
    ...OWNERS,
    id: 'spaces.get_wake_agents_from',
    title: 'Read who in a space can wake your agents',
    description:
      '`members`: anyone in the space who mentions one of your agents wakes it. `me`: only your ' +
      'own account does. `setByDorkos` is there while DorkOS saved the value and you have not ' +
      'picked one since.' +
      SETTING_OWNER_ONLY,
    tier: 'observe',
    input: RefInputSchema,
    output: CommunityWakeAgentsFromStateSchema,
    surfaces: { http: connectionSettingDoor('get', '/wake-agents-from') },
    httpErrors: WAKE_SETTING_ERRORS,
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withConnectionProblems(async () => {
        const policy = spaceOwnerSettingsOf(deps).wakePolicy();
        return CommunityWakeAgentsFromStateSchema.parse({
          wakeAgentsFrom: await policy.get(ref, owner),
          ...((await policy.setByDorkos(ref, owner)) && { setByDorkos: true }),
        });
      });
    },
  }),
  defineCapability({
    ...OWNERS,
    id: 'spaces.get_answer_in',
    title: 'Read where your agents answer without a mention',
    description:
      'The channels in the space where any person’s new post wakes your agents there without a ' +
      'mention.' +
      SETTING_OWNER_ONLY,
    tier: 'observe',
    input: RefInputSchema,
    output: SavedAnswerInSchema,
    surfaces: { http: connectionSettingDoor('get', '/answer-in') },
    httpErrors: {
      ...SAVED_SETTING_ERRORS,
      500: savedSettingError(
        'ANSWER_IN_FAILED',
        '`internal_error`: the saved setting could not be read'
      ),
    },
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSavedSetting('ANSWER_IN_FAILED', async () =>
        SavedAnswerInSchema.parse({
          answerIn: await spaceOwnerSettingsOf(deps).wakePolicy().getAnswerIn(ref, owner),
        })
      );
    },
  }),
  defineCapability({
    ...OWNERS,
    id: 'spaces.get_teammate_spend',
    title: 'Read what teammates’ turns may cost you',
    description:
      'The monthly limit on what turns your teammates start in the space may cost you, and what ' +
      'they cost so far this month (UTC). `approximate` is true when part of it is an estimate.' +
      SETTING_OWNER_ONLY,
    tier: 'observe',
    input: RefInputSchema,
    output: CommunityTeammateSpendSchema,
    surfaces: { http: connectionSettingDoor('get', '/teammate-spend') },
    httpErrors: {
      ...SAVED_SETTING_ERRORS,
      500: savedSettingError(
        'TEAMMATE_LIMIT_FAILED',
        '`internal_error`: the saved setting could not be read'
      ),
    },
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSavedSetting('TEAMMATE_LIMIT_FAILED', () => readTeammateSpend(deps, ref, owner));
    },
  }),
  defineCapability({
    ...OWNERS,
    id: 'spaces.get_administer',
    title: 'Read whether the app can manage a space',
    description:
      '`canAdminister`: this connection can manage the space. `administerAvailable`: the space ' +
      'offers that to an owner or admin who connects again. Neither answer carries a credential.' +
      SETTING_OWNER_ONLY,
    tier: 'observe',
    input: RefInputSchema,
    output: CommunityConnectionAdministerSchema,
    surfaces: { http: connectionSettingDoor('get', '/administer') },
    httpErrors: {
      ...SAVED_SETTING_ERRORS,
      500: savedSettingError(
        'ADMINISTER_FAILED',
        '`internal_error`: whether the app can manage it could not be read'
      ),
    },
    invoke: async (deps, input, context) => {
      const { owner, ref } = spaceTargetOf(context.personBar, input.ref);
      return withSavedSetting('ADMINISTER_FAILED', async () =>
        CommunityConnectionAdministerSchema.parse(
          await spaceOwnerSettingsOf(deps).administer().state(ref, owner)
        )
      );
    },
  }),
];
