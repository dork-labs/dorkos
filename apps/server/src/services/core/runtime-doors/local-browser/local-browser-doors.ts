/**
 * The Agent browser's human controls the capability mount serves (DOR-4978), with the answers
 * their hand routes in `routes/local-browser*.ts` gave: which browser modes this computer has,
 * the named profiles a page at a time, letting an agent use a profile
 * (`local-browser-share-capability.ts`) and stopping it, the refused new
 * profile, clearing a profile's sign-ins and deleting a profile; and, from
 * `local-browser-controls.ts`, the page and handoff controls.
 *
 * **The owner at this computer** (`http.callerBar: 'local-browser'`, `lib/http/local-browser-bar.ts`):
 * the Agent browser's own decision, the same functions the hand routes still run, before the
 * input is read, on the REST path and on `/invoke` alike. A control that takes a person adds the
 * person check in its route's own sentence. Below the mount a call has no pass and is refused
 * `person_only`; there is no MCP tool. Agents use the browser through `local_browser.*`
 * (`../capabilities.ts`), never these.
 *
 * Every failure the handlers did not refuse on purpose answers the hand routes' one sentence
 * (`LOCAL_BROWSER_FAILED`), never an error's own words.
 *
 * @module services/core/runtime-doors/local-browser/local-browser-doors
 */
import { z } from 'zod';
import {
  LocalBrowserCapabilitiesSchema,
  LocalBrowserProfileIdSchema,
  LocalBrowserProfileSchema,
  type LocalBrowserProfile,
} from '@dorkos/shared/local-browser';
import type { LocalBrowserPersonOnly } from '@dorkos/shared/capabilities';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';

import {
  assertPageCursor,
  keysetPage,
  oldestFirstKey,
} from '../../../../lib/paging/keyset-page.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { localBrowserControlCapabilities } from './local-browser-controls.js';
import { AREA_NOTE, OFF, OFF_404, doorDeps } from './local-browser-door-deps.js';
import { PROFILE_GONE, shareProfileCapability } from './local-browser-share-capability.js';
import {
  BROWSER_CONTROL_ERRORS,
  BROWSER_INPUT,
  FAILED_500,
  browserAnswer,
} from './local-browser-refusals.js';

/** The list's name, bound into its cursors, as the hand route named it. */
const PROFILES_LIST = 'local-browser-profiles';

/** The 404 a profile door documents: the profile is gone, or no browser is here. */
const PROFILE_404 = {
  description:
    '`not_found`: the browser profile no longer exists; `unknown_capability`: no Agent browser here',
  says: {
    PROFILE_NOT_FOUND: { code: 'not_found', detail: PROFILE_GONE },
    LOCAL_BROWSER_OFF: OFF_404,
  },
} as const;

/** The refusal for a profile that is gone. */
function profileGone(): CapabilityToolError {
  return new CapabilityToolError({ code: 'PROFILE_NOT_FOUND', error: PROFILE_GONE });
}

/** `local-browser.get_modes`: the browser modes this computer has. */
const getModesCapability = defineCapability({
  id: 'local-browser.get_modes',
  title: 'Read the Agent browser’s modes',
  description:
    'Reports the two owned browser modes, managed versions and defaults on this computer. Only ' +
    'the owner, at this computer.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: LocalBrowserCapabilitiesSchema,
  httpErrors: { 404: OFF, 500: FAILED_500 },
  surfaces: {
    http: {
      method: 'get',
      path: '/api/local-browser/capabilities',
      audience: 'person',
      callerBar: 'local-browser',
    },
  },
  invoke: async (deps) => browserAnswer('local-browser.get_modes', () => doorDeps(deps).modes()),
});

/** `local-browser.list_profiles`: the named profiles, oldest first, a page at a time. */
const listProfilesCapability = defineCapability({
  id: 'local-browser.list_profiles',
  title: 'List named browser profiles',
  description:
    'Lists each named browser profile and the agents a person let use it, oldest first. A page ' +
    'at a time: pass `nextCursor` back as `cursor` for the next page; null on the last one. Only ' +
    'the owner, at this computer.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: z.object({ profiles: z.array(LocalBrowserProfileSchema), nextCursor: nextCursorOutput }),
  httpErrors: { 404: OFF, 500: FAILED_500 },
  surfaces: {
    http: {
      method: 'get',
      path: '/api/local-browser/profiles',
      audience: 'person',
      callerBar: 'local-browser',
    },
  },
  invoke: async (deps, query) =>
    browserAnswer('local-browser.list_profiles', () => {
      // The cursor is checked before the list is read, as the hand route did.
      assertPageCursor(PROFILES_LIST, query.cursor, invalidCursor);
      const page = keysetPage(
        PROFILES_LIST,
        doorDeps(deps).profiles.list(),
        (profile: LocalBrowserProfile) => oldestFirstKey([profile.createdAt, profile.id]),
        query,
        invalidCursor
      );
      return { profiles: page.items, nextCursor: page.nextCursor };
    }),
});

/** `local-browser.stop_profile_share`: one agent stops using one profile. */
const stopProfileShareCapability = defineCapability({
  id: 'local-browser.stop_profile_share',
  title: 'Stop an agent using a browser profile',
  description:
    'The agent’s next browser call in that profile is refused. The path names both the profile ' +
    'and the agent. It works during any turn and asks no step-up: it only takes access away. ' +
    'Only the owner, in person, at this computer.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: z.string(), agentId: z.string() }),
  output: LocalBrowserProfileSchema,
  httpErrors: { 404: PROFILE_404, 500: FAILED_500 },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/local-browser/profiles/{id}/agents/{agentId}',
      audience: 'person',
      callerBar: 'local-browser',
      localBrowserPersonOnly: 'Only you can change browser sharing.',
    },
  },
  invoke: async (deps, { id, agentId }) =>
    browserAnswer('local-browser.stop_profile_share', () => {
      const { profiles } = doorDeps(deps);
      if (!profiles.get(id)) throw profileGone();
      profiles.unbind(id, agentId);
      return profiles.get(id) as LocalBrowserProfile;
    }),
});

/** What a new named profile is told: named profiles are cut for launch. */
const PROFILES_CLOSED = 'New browser profiles aren’t available.';

/**
 * `local-browser.create_profile`: always refused. Named profiles are cut for launch (DOR-4105):
 * the panel can't show one, so no one may make one, and a hidden sign-in store is access the
 * person can't see or remove. The path stays so a caller hears why.
 */
const createProfileCapability = defineCapability({
  id: 'local-browser.create_profile',
  title: 'Create a named browser profile (refused)',
  description:
    'Named profiles are cut for launch: the app can’t show one, so this always refuses with ' +
    '`forbidden`. Listing and deleting existing profiles still work. Only the owner, at this ' +
    'computer, reaches the refusal.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  // Whatever the body holds, the answer is the refusal, as the hand route never read it.
  input: z.preprocess(() => ({}), z.object({})),
  output: z.object({}),
  httpErrors: {
    403: {
      description: '`forbidden`: new browser profiles aren’t available',
      says: { PROFILES_CLOSED: { code: 'forbidden', detail: PROFILES_CLOSED } },
    },
    404: OFF,
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/local-browser/profiles',
      audience: 'person',
      callerBar: 'local-browser',
    },
  },
  invoke: async (deps) => {
    // Where the browser did not start, the path answers as every other door does.
    doorDeps(deps);
    throw new CapabilityToolError({ code: 'PROFILES_CLOSED', error: PROFILES_CLOSED });
  },
});

/** The removals' person check, as their hand routes said it. */
const IN_PERSON: LocalBrowserPersonOnly = 'Only you can do this, from DorkOS.';

/** What a removal documents besides its success. */
const REMOVAL_ERRORS = { ...BROWSER_CONTROL_ERRORS, 404: PROFILE_404 };

/**
 * Remove a profile's sign-ins, or the whole profile, and record it in Activity.
 *
 * @param deps - The capability deps.
 * @param id - The profile, `default` for Your browser's own sign-ins.
 * @param deleting - Delete the profile, not only its sign-ins.
 */
function removeProfile(deps: CapabilityDeps, id: string, deleting: boolean) {
  const door = deleting ? 'local-browser.delete_profile' : 'local-browser.forget_sign_ins';
  return browserAnswer(
    door,
    async () => {
      const { profiles, removal, audit } = doorDeps(deps);
      if ((deleting || id !== 'default') && !profiles.get(id)) throw profileGone();
      await (deleting ? removal.delete(id) : removal.forget(id === 'default' ? null : id));
      audit({
        action: deleting ? 'local_browser.profile.delete' : 'local_browser.sign_ins.forget',
        operation: 'remove',
        summary: deleting ? 'Deleted Agent browser profile' : 'Forgot Agent browser sign-ins',
        outcome: 'ok',
        source: { surface: 'app' },
        target: { type: 'browser-profile', id },
      });
      return { success: true as const };
    },
    deps.localBrowserDoorDeps?.refusalOf
  );
}

/** `local-browser.forget_sign_ins`: every site's sign-ins in one profile, gone. */
const forgetSignInsCapability = defineCapability({
  id: 'local-browser.forget_sign_ins',
  title: 'Forget every site in a browser profile',
  description:
    'Removes all cookies and site storage; the profile and its agent bindings remain. The ' +
    'default profile also clears the embedded browser and older saved browser state. Refused ' +
    'while a window, sign-in, handoff or unfinished close holds the profile. This can’t be ' +
    'undone. Only the owner, in person, at this computer.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: LocalBrowserProfileIdSchema }).strict(),
  output: z.object({ success: z.literal(true) }),
  httpErrors: REMOVAL_ERRORS,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/local-browser/profiles/{id}/forget-sign-ins',
      audience: 'person',
      callerBar: 'local-browser',
      localBrowserPersonOnly: IN_PERSON,
      bodyMustMatchPath: true,
      inputRefusal: { detail: BROWSER_INPUT },
    },
  },
  invoke: async (deps, { id }) => removeProfile(deps, id, false),
});

/** `local-browser.delete_profile`: a named profile, its folder and its agent bindings, gone. */
const deleteProfileCapability = defineCapability({
  id: 'local-browser.delete_profile',
  title: 'Delete a browser profile',
  description:
    'Removes the whole profile folder and all its agent bindings before dropping its record. ' +
    'Refused while a window, sign-in, handoff or unfinished close holds the profile. This can’t ' +
    'be undone. Only the owner, in person, at this computer.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: LocalBrowserProfileIdSchema.refine((id) => id !== 'default') }).strict(),
  output: z.object({ success: z.literal(true) }),
  httpErrors: REMOVAL_ERRORS,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/local-browser/profiles/{id}',
      audience: 'person',
      callerBar: 'local-browser',
      localBrowserPersonOnly: IN_PERSON,
      bodyMustMatchPath: true,
      deleteBody: true,
      inputRefusal: { detail: BROWSER_INPUT },
    },
  },
  invoke: async (deps, { id }) => removeProfile(deps, id, true),
});

/**
 * The Agent browser's human controls on the mount, on every server (`computerReadsDomains`): where
 * the browser did not start, each answers the mount's own "not on this computer" 404.
 */
export const localBrowserDoorDomain: CapabilityDomain = {
  name: 'local-browser',
  capabilities: [
    getModesCapability,
    listProfilesCapability,
    shareProfileCapability,
    stopProfileShareCapability,
    createProfileCapability,
    forgetSignInsCapability,
    deleteProfileCapability,
    ...localBrowserControlCapabilities,
  ],
};
