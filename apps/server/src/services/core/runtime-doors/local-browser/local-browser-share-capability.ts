/**
 * Letting an agent use a named Agent browser profile, as the capability the mount serves on
 * `POST /api/local-browser/profiles/{id}/agents` (DOR-4978): the same answers the hand route had.
 *
 * The owner at this computer, in person (`http.callerBar: 'local-browser'` with
 * `localBrowserPersonOnly`), before the input is read, on the REST path and on `/invoke` alike.
 * Every call then waits on "Confirm it's you" (`stepUpHold`), and nothing changes until it passes.
 * The bar runs afresh on the request that confirms: one it refuses changes nothing, and the browser
 * that asked reads why (`http.refusedConfirm`).
 *
 * The sheet names the agent's real folder, because an agent picks its own name. That folder is
 * bound into the hold (`heldState`): an agent that moved since is a new question.
 *
 * @module services/core/runtime-doors/local-browser/local-browser-share-capability
 */
import { z } from 'zod';
import {
  LocalBrowserProfileBindSchema,
  LocalBrowserProfileSchema,
  type LocalBrowserProfile,
} from '@dorkos/shared/local-browser';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import {
  AREA_NOTE,
  OFF_404,
  doorDeps,
  type LocalBrowserDoorDeps,
} from './local-browser-door-deps.js';
import { BROWSER_INPUT, FAILED_500, browserAnswer } from './local-browser-refusals.js';

/** This door's id. */
const ID = 'local-browser.share_profile';

/** A profile that is gone, in the hand route's words. */
export const PROFILE_GONE = 'That browser profile no longer exists. Refresh and try again.';

/** An agent that is gone, or that lives in another folder than the one confirmed. */
const AGENT_GONE = 'That agent no longer exists.';

/** Sharing while the agent works, or for a chat that is not the agent's own. */
const OUTSIDE_TURN = 'Wait until this agent’s turn ends, then share.';

const ShareInputSchema = LocalBrowserProfileBindSchema.extend({
  id: z.string().describe('The browser profile.'),
  sessionId: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('The chat the agent uses the profile in. Without one, the request is refused.'),
}).strict();

/** The agent as this computer has it now, and the profile it may use. */
interface Standing {
  readonly door: LocalBrowserDoorDeps;
  readonly profile: LocalBrowserProfile;
  readonly agent: { readonly name: string; readonly projectPath: string };
}

/**
 * What a share acts on as it stands, or its refusal: the profile, then the agent, then whether the
 * agent's chat is outside a turn. Asked before the hold, and again on the confirm.
 *
 * @param deps - The capability deps.
 * @param input - The call.
 * @param confirmed - Whether this is the folder the person confirmed; every folder is, before.
 */
async function standing(
  deps: CapabilityDeps,
  { id, agentId, sessionId }: z.infer<typeof ShareInputSchema>,
  confirmed: (projectPath: string) => boolean = () => true
): Promise<Standing> {
  const door = doorDeps(deps);
  const profile = door.profiles.get(id);
  if (!profile) throw new CapabilityToolError({ code: 'PROFILE_NOT_FOUND', error: PROFILE_GONE });
  const agent = door.sharing.agent(agentId);
  if (!agent || !confirmed(agent.projectPath))
    throw new CapabilityToolError({ code: 'SHARE_AGENT_NOT_FOUND', error: AGENT_GONE });
  if (!sessionId || !(await door.sharing.mayShare?.(agentId, sessionId)))
    throw new CapabilityToolError({ code: 'SHARE_OUTSIDE_TURN', error: OUTSIDE_TURN });
  return { door, profile, agent };
}

/** `local-browser.share_profile`: one agent may use one profile, once the person confirms. */
export const shareProfileCapability = defineCapability({
  id: ID,
  title: 'Let an agent use a browser profile',
  description:
    'The agent can use everything the profile is signed in to. Nothing changes until the person ' +
    'confirms it’s them through the step-up routes. Refused while the agent is in a turn. Only ' +
    'the owner, in person, at this computer.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ShareInputSchema,
  output: LocalBrowserProfileSchema,
  stepUpHold: {
    action: 'browser-profile.bind',
    statement: (deps, input) =>
      browserAnswer(ID, async () => {
        const { profile, agent } = await standing(deps, input);
        const { id: profileId, agentId, sessionId } = input;
        return {
          target: profile.label,
          input: { profileId, agentId, sessionId },
          // An agent picks its own name, so the folder says which agent this really is.
          reason: `${agent.name} (${agent.projectPath}) can use everything you’re signed in to in this profile.`,
          heldState: agent.projectPath,
        };
      }),
  },
  httpErrors: {
    403: {
      description:
        '`outside_turn`: the agent is in a turn, or no chat of its own was named; or not the ' +
        'owner, in person, at this computer (`operator_only`, `owner_only`, `person_only`)',
      says: { SHARE_OUTSIDE_TURN: { code: 'outside_turn', detail: OUTSIDE_TURN } },
    },
    404: {
      description:
        '`not_found`: the browser profile or agent no longer exists; `unknown_capability`: no ' +
        'Agent browser here',
      says: {
        PROFILE_NOT_FOUND: { code: 'not_found', detail: PROFILE_GONE },
        SHARE_AGENT_NOT_FOUND: { code: 'not_found', detail: AGENT_GONE },
        LOCAL_BROWSER_OFF: OFF_404,
      },
    },
    500: FAILED_500,
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/local-browser/profiles/{id}/agents',
      audience: 'person',
      callerBar: 'local-browser',
      localBrowserPersonOnly: 'Only you can share a browser.',
      query: ['sessionId'],
      stepUp: { kind: 'hold' },
      refusedConfirm: 'Only this DorkOS owner, on this computer, can change who uses a profile.',
      inputRefusal: { detail: BROWSER_INPUT },
    },
  },
  invoke: async (deps, input, context) =>
    browserAnswer(ID, async () => {
      // The person confirmed this folder. An agent that moved since is a new question.
      const { door, agent } = await standing(
        deps,
        input,
        (projectPath) => sealHeldState(projectPath) === context.heldState
      );
      door.profiles.bind(input.id, input.agentId, agent.projectPath);
      return door.profiles.get(input.id) as LocalBrowserProfile;
    }),
});
