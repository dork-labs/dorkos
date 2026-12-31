/**
 * Who sent a direct send, and what that decides (spec `send-to-an-agent`
 * §6.2, §7.1, §7.3, §7.6): the caller key, the origin's `wordsTrusted` and
 * `marked`, the bounds on the turn's level, and the name the chat and the
 * answer use.
 *
 * Every value here comes from `context.caller`, which only the server sets,
 * and from the server's own records: a program's row, an agent's running
 * turns. Nothing a caller sends can raise its level, trust its words or claim
 * another kind (invariant A6).
 *
 * | Caller          | Bounds on the turn                                | Words trusted | Marked                  |
 * | --------------- | ------------------------------------------------- | ------------- | ----------------------- |
 * | the person      | the network hold, when the request is held to it  | yes           | no                      |
 * | a program       | its own level (the lowest until its owner sets one) | when its owner trusted them | when not trusted |
 * | an agent        | what its own running turns carry                  | no            | when its turn was marked |
 * | a peer          | the lowest level                                  | no            | yes                     |
 *
 * The target agent's own level always holds too, and needs no bound here: every
 * turn is held to its agent's current level when it starts, whatever its chat
 * was raised to (`core/turn-power/agent-level-bound.ts`).
 *
 * @module services/runs/sends/send-caller
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import type { DirectSendCaller } from '@dorkos/shared/turn-port';
import { LOWEST_LEVEL, programTurnOf } from '../../../lib/program-reach/program-reach.js';
import type { CallerIdentity } from '../../core/capabilities/context/caller.js';
import { callerKeyOf, type AgentTurnHold, type DirectSendDeps } from './send-deps.js';

/** The bound a turn the network hold holds is kept to (`NETWORK_TURN_CEILING`). */
const NETWORK_BOUND: TurnPermissionBound = 'runtime-default';

/** The name each peer credential is shown and audited by (§6.2). */
const PEER_NAMES = {
  'override-key': 'MCP override key',
  'local-token': 'Local MCP token',
} as const;

/** A direct send's caller, as the handler decided it. */
export interface SendCallerFacts {
  /** The caller, as the server set it. */
  readonly identity: CallerIdentity;
  /** The origin's caller kind. */
  readonly kind: DirectSendCaller;
  /** `<kind>:<id>`, from the credential only (§6.2). */
  readonly key: string;
  /** The name the chat and the answer use. */
  readonly name: string;
  /** The origin's `wordsTrusted`. */
  readonly wordsTrusted: boolean;
  /** The origin's `marked`: an agent whose running turn carried the outside mark. */
  readonly marked: boolean;
  /** The bounds on the turn, or `undefined` when only the chat's own level holds. */
  readonly ceiling?: TurnPermissionCeiling;
  /** The caller's own level, for a program or a peer; `null` when the agent's level holds. */
  readonly level: TurnPermissionLevel | null;
}

/** What the caller rules read of the request. */
export interface SendCallerRequest {
  /** Whether the network hold holds a turn this request starts (`networkTurnHeld`). */
  readonly networkTurnHeld: boolean;
  /** What an agent caller's own work carries (`agentTurnHold`). */
  readonly agentHold?: AgentTurnHold;
}

/**
 * What an approval card calls a caller that is not an agent: a program by its
 * name, a peer by its credential. The owner's own card needs no name.
 *
 * @param caller - Who is calling, as the server set it.
 * @param deps - The programs' names.
 */
export function cardNameOf(
  caller: CallerIdentity,
  deps: Pick<DirectSendDeps, 'programName'> | undefined
): string | undefined {
  if (caller.kind === 'peer') return PEER_NAMES[caller.credential];
  return caller.kind === 'program' ? deps?.programName(caller.keyId) : undefined;
}

/** A list of bounds as the start input's ceiling: one alone, or the list. */
function ceilingOf(bounds: readonly TurnPermissionBound[]): TurnPermissionCeiling | undefined {
  if (bounds.length === 0) return undefined;
  return bounds.length === 1 ? bounds[0]! : bounds;
}

/** The bounds a ceiling holds, flat. */
function boundsOf(ceiling: TurnPermissionCeiling | undefined): readonly TurnPermissionBound[] {
  if (ceiling === undefined) return [];
  return Array.isArray(ceiling) ? ceiling : [ceiling as TurnPermissionBound];
}

/**
 * Decide everything about a send's caller once, at acceptance.
 *
 * @param identity - `context.caller`.
 * @param request - What the request says about the network hold, and what an agent's work carries.
 * @param deps - The callers' names, from boot.
 */
export function sendCallerOf(
  identity: CallerIdentity,
  request: SendCallerRequest,
  deps: Pick<DirectSendDeps, 'programName' | 'agentName'>
): SendCallerFacts {
  const key = callerKeyOf(identity);
  switch (identity.kind) {
    case 'person': {
      const ceiling = request.networkTurnHeld ? NETWORK_BOUND : undefined;
      return {
        identity,
        kind: 'person',
        key,
        name: 'The owner',
        wordsTrusted: true,
        marked: false,
        ...(ceiling !== undefined ? { ceiling } : {}),
        level: null,
      };
    }
    case 'program': {
      const turn = programTurnOf(identity.keyId);
      const bounds = [
        ...(request.networkTurnHeld ? [NETWORK_BOUND] : []),
        withKeyRecord(turn.bound),
      ];
      return {
        identity,
        kind: 'program',
        key,
        name: deps.programName(identity.keyId),
        wordsTrusted: !turn.marked,
        marked: false,
        ceiling: ceilingOf(bounds)!,
        level: turn.bound,
      };
    }
    case 'agent': {
      const hold = request.agentHold ?? { marked: false };
      const bounds = [
        ...(request.networkTurnHeld ? [NETWORK_BOUND] : []),
        ...boundsOf(hold.ceiling),
      ];
      const ceiling = ceilingOf(bounds);
      return {
        identity,
        kind: 'agent',
        key,
        name: deps.agentName(identity.agentId),
        wordsTrusted: false,
        marked: hold.marked,
        ...(ceiling !== undefined ? { ceiling } : {}),
        level: null,
      };
    }
    case 'peer':
      return {
        identity,
        kind: 'peer',
        key,
        name: PEER_NAMES[identity.credential],
        wordsTrusted: false,
        marked: false,
        ceiling: withKeyRecord(LOWEST_LEVEL),
        level: LOWEST_LEVEL,
      };
  }
}
