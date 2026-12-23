/**
 * The Agent browser's human controls the capability mount serves (DOR-4978), with the answers
 * their hand routes in `routes/local-browser*.ts` gave: which browser modes this computer has,
 * the named profiles a page at a time, and stopping an agent using a profile.
 *
 * **The owner at this computer** (`http.callerBar: 'local-browser'`, `lib/http/local-browser-bar.ts`):
 * the Agent browser's own decision, the same functions the hand routes still run, before the
 * input is read, on the REST path and on `/invoke` alike. Stopping a share adds the person check
 * in that route's own sentence. Below the mount a call has no pass and is refused
 * `person_only`; there is no MCP tool. Agents use the browser through `local_browser.*`
 * (`../capabilities.ts`), never these.
 *
 * Every failure the handlers did not refuse on purpose answers the hand routes' one sentence
 * (`LOCAL_BROWSER_FAILED`), never an error's own words.
 *
 * @module services/core/runtime-doors/local-browser-doors
 */
import { z } from 'zod';
import {
  LocalBrowserCapabilitiesSchema,
  LocalBrowserProfileSchema,
  type LocalBrowserCapabilities,
  type LocalBrowserProfile,
} from '@dorkos/shared/local-browser';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';

import { logger } from '../../../lib/logger.js';
import { assertPageCursor, keysetPage, oldestFirstKey } from '../../../lib/paging/keyset-page.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** What the doors read from the composition root. */
interface LocalBrowserDoorDeps {
  /** The browser modes this computer has (`LocalBrowserService.capabilities`). */
  modes: () => LocalBrowserCapabilities;
  /** The named profiles and who may use them (`LocalBrowserProfileStore`). */
  profiles: {
    list(): LocalBrowserProfile[];
    get(id: string): LocalBrowserProfile | undefined;
    unbind(profileId: string, agentId: string): void;
  };
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The Agent browser's human controls, once the browser service and its profiles started. */
    localBrowserDoorDeps?: LocalBrowserDoorDeps;
  }
}

/**
 * The doors' deps as the composition root spreads them in: none until the profiles started,
 * where the hand routes did not run either.
 *
 * @param browser - The browser service, for its modes.
 * @param profiles - The profile routes' deps, once the profile store started.
 */
export function localBrowserDoorDepsOf(
  browser: { capabilities(): LocalBrowserCapabilities },
  profiles: { profiles: LocalBrowserDoorDeps['profiles'] } | undefined
): Pick<CapabilityDeps, 'localBrowserDoorDeps'> {
  if (!profiles) return {};
  return {
    localBrowserDoorDeps: { modes: () => browser.capabilities(), profiles: profiles.profiles },
  };
}

/** The list's name, bound into its cursors, as the hand route named it. */
const PROFILES_LIST = 'local-browser-profiles';

/** What any failure answers, as the hand routes said it. */
const BROWSER_FAILED = 'Couldn’t use the browser. Try again.';

/** A profile that is gone, in the hand route's words. */
const PROFILE_GONE = 'That browser profile no longer exists. Refresh and try again.';

/** The 500 every door documents, in the hand routes' words. */
const FAILED_500 = {
  description: '`internal_error`: the browser could not be used',
  says: { LOCAL_BROWSER_FAILED: { code: 'internal_error', detail: BROWSER_FAILED } },
} as const;

/** What a door answers where the browser did not start, as the mount does for a domain that did not. */
const NOT_HERE = "This isn't available on this computer.";

/** The 404 a door answers where the browser did not start (no hand route was mounted there). */
const OFF_404 = {
  code: 'unknown_capability',
  detail: NOT_HERE,
} as const;

/** The doors' deps, or the refusal a door answers without them. */
function doorDeps(deps: CapabilityDeps): LocalBrowserDoorDeps {
  if (!deps.localBrowserDoorDeps)
    throw new CapabilityToolError({ code: 'LOCAL_BROWSER_OFF', error: NOT_HERE });
  return deps.localBrowserDoorDeps;
}

/** The 404 every door documents: no browser on this computer. */
const OFF = {
  description: '`unknown_capability`: the Agent browser did not start on this computer',
  says: { LOCAL_BROWSER_OFF: OFF_404 },
} as const;

/**
 * Run one door, answering any failure it did not refuse on purpose with the hand routes' one
 * sentence; the error itself goes to the log.
 */
async function browserAnswer<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    logger.error('[Browser] A human control failed', { err });
    throw new CapabilityToolError({ code: 'LOCAL_BROWSER_FAILED', error: BROWSER_FAILED });
  }
}

/** Where every door sits: the owner, at this computer. */
const AREA_NOTE = 'the owner’s own browser controls; agents use the browser through its own tools';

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
  invoke: async (deps) => browserAnswer(() => doorDeps(deps).modes()),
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
    browserAnswer(() => {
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
  httpErrors: {
    404: {
      description:
        '`not_found`: the browser profile no longer exists; `unknown_capability`: no Agent browser here',
      says: {
        PROFILE_NOT_FOUND: { code: 'not_found', detail: PROFILE_GONE },
        LOCAL_BROWSER_OFF: OFF_404,
      },
    },
    500: FAILED_500,
  },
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
    browserAnswer(() => {
      const { profiles } = doorDeps(deps);
      if (!profiles.get(id))
        throw new CapabilityToolError({ code: 'PROFILE_NOT_FOUND', error: PROFILE_GONE });
      profiles.unbind(id, agentId);
      return profiles.get(id) as LocalBrowserProfile;
    }),
});

/**
 * The Agent browser's human controls on the mount, on every server (`computerReadsDomains`): where
 * the browser did not start, each answers the mount's own "not on this computer" 404.
 */
export const localBrowserDoorDomain: CapabilityDomain = {
  name: 'local-browser',
  capabilities: [getModesCapability, listProfilesCapability, stopProfileShareCapability],
};
