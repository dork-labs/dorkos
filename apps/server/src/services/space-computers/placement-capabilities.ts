/**
 * Where an agent runs, and moving it (spec `space-computer-contract` §9, step
 * W18): `agents.placement`, which any caller reads, and `agents.place`, which
 * only a person may call.
 *
 * An agent never moves itself or another agent: `agents.place` has no MCP
 * surface, takes the person bar on every door, and its handler refuses again
 * whatever got past a door without the bar's own pass. An agent computer's call
 * is refused by the wire table (`record-writes.ts`). What a move does is
 * `agent-moves.ts`.
 *
 * @module services/space-computers/placement-capabilities
 */
import {
  AgentPlaceInputSchema,
  AgentPlacementInputSchema,
  AgentPlacementSchema,
  type AgentPlacement,
} from '@dorkos/shared/space-computers';
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import type { AgentMoves, MoveRefusal } from './agent-moves.js';
import { agentMoves, keepsNoComputerRecords } from './index.js';

/** What each door says when it can't, word for word. */
const refusals = ownRefusals({
  AGENT_NOT_FOUND: {
    status: 404,
    code: 'agent_not_found',
    detail: 'No agent has that id.',
    when: 'no agent on this space has that id',
  },
  COMPUTER_NOT_LINKED: {
    status: 404,
    code: 'not_found',
    detail: 'That computer isn’t linked.',
    when: 'the space has no such computer, or it was unlinked',
  },
  OTHER_COMPUTERS_OFF: {
    status: 409,
    code: 'conflict',
    detail: 'Turn on other computers in settings first.',
    when: 'running agents on other computers is off in settings',
  },
  AGENT_ALREADY_THERE: {
    status: 409,
    code: 'conflict',
    detail: 'This agent already runs there.',
    when: 'the agent already runs on that computer',
  },
  AGENT_MOVING: {
    status: 409,
    code: 'conflict',
    detail: 'This agent is already moving.',
    when: 'a move of the agent is under way',
  },
  AGENT_WORKING: {
    status: 409,
    code: 'conflict',
    detail: 'Wait for its current work to finish, or stop it, then move it.',
    when: 'the agent is working',
  },
  COMPUTER_FULL: {
    status: 409,
    code: 'conflict',
    detail: 'That computer has all the agents it can run.',
    when: 'the computer already has as many agents as one can run',
  },
});

/** Each refusal of a move, as the door says it. */
const SAID = {
  off: 'OTHER_COMPUTERS_OFF',
  no_computer: 'COMPUTER_NOT_LINKED',
  no_agent: 'AGENT_NOT_FOUND',
  already_there: 'AGENT_ALREADY_THERE',
  moving: 'AGENT_MOVING',
  busy: 'AGENT_WORKING',
  full: 'COMPUTER_FULL',
} as const satisfies Record<MoveRefusal, string>;

/** The moves, or why this computer has none. */
function movesOf(): AgentMoves {
  if (keepsNoComputerRecords()) {
    throw new CapabilityToolError({
      code: 'SPACE_COMPUTERS_UNSUPPORTED',
      error: 'This computer keeps no computer records; its home does.',
    });
  }
  const moves = agentMoves();
  if (!moves) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  return moves;
}

/** Where an agent runs now, as both doors answer it. */
function placementOf(moves: AgentMoves, agentId: string): AgentPlacement {
  const { hostId, move } = moves.where(agentId);
  if (hostId === undefined) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  return {
    agentId,
    hostId,
    move:
      move === undefined || move.phase === 'done'
        ? null
        : { toHostId: move.toHostId, phase: move.phase, askedAt: move.askedAt },
  };
}

/** `agents.placement`: where an agent runs. */
const readPlacementCapability = defineCapability({
  id: 'agents.placement',
  title: 'See where an agent runs',
  description:
    'The computer an agent runs on, by its id in `space-computers.list`, and its move to another ' +
    'computer while one is under way.',
  tier: 'observe',
  area: 'agents',
  input: AgentPlacementInputSchema,
  output: AgentPlacementSchema,
  surfaces: { http: { method: 'get', path: '/api/agents/{agentId}/placement' } },
  httpErrors: { 404: refusals.httpErrors[404]! },
  invoke: async (_deps, input) => {
    const moves = movesOf();
    if (!moves.knows(input.agentId)) throw refusals.refuse('AGENT_NOT_FOUND');
    return placementOf(moves, input.agentId);
  },
});

/** `agents.place`: a person moves an agent to a computer. */
const placeAgentCapability = defineCapability({
  id: 'agents.place',
  title: 'Move an agent to another computer',
  description:
    'Move an agent to one of this space’s computers, or back to the home. Refused while the agent ' +
    'is working. The old computer gives the agent up first, which takes a few seconds, or about ' +
    'six minutes when that computer is away; messages wait until then. Chats the agent already had ' +
    'stay on the old computer. Only a person may: agents can’t move an agent.',
  tier: 'act',
  area: null,
  areaNote: 'where an agent runs, which only a person changes; no agent moves an agent',
  input: AgentPlaceInputSchema,
  output: AgentPlacementSchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/agents/{agentId}/placement',
      audience: 'person',
      callerBar: 'person',
      personCopy: {
        code: 'person_only',
        subject: 'agents',
        agent: 'Agents can’t move an agent. A person moves it in the app.',
      },
    },
  },
  httpErrors: refusals.httpErrors,
  invoke: async (_deps, input, context) => {
    // The bar's own pass, never a key it let through with login off.
    if (context?.personBar?.caller !== 'person') {
      throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
    }
    const moves = movesOf();
    const answer = moves.ask({ agentId: input.agentId, hostId: input.hostId });
    if (!answer.ok) throw refusals.refuse(SAID[answer.why]);
    return placementOf(moves, input.agentId);
  },
});

/** Where an agent runs, and moving it: the computer record's share of the `agents.` ids. */
export const agentPlacementDomain: CapabilityDomain = {
  name: 'agents',
  capabilities: [readPlacementCapability, placeAgentCapability],
};
