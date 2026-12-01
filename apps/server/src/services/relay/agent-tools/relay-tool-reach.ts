/**
 * What the relay tools reach in other domains, handed in through
 * `AgentToolDeps.relayReach` rather than imported (spec
 * `computer-side-starts-alone` §5.1, C9b), as the tasks and core tools' reach is.
 *
 * Imported, these would have added pairs to the services import boundary;
 * handed in, `relay/agent-tools/` imports no other domain by value. Boot fills
 * it (`startup/agent-tool-reach/relay-tool-reach.ts`). Unwired, turning a chat
 * connection back on refuses, and no call is decided as another action.
 *
 * Types only: every field is the helper's own signature.
 *
 * @module services/relay/agent-tools/relay-tool-reach
 */
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import type { escalatedGrantFor } from '../../core/capabilities/tool-call-escalation.js';
import type { gateCallerOf } from '../../tasks/agent-mode/agent-mode-escalation.js';
import type { readOutside } from '../../tasks/credits/credits-work.js';
import type { noteBeatBypass } from '../../heartbeats/beat-turns.js';
import type { deliverOverRelay, RelayDeliveryOutcome } from '../../notifications/channels/relay.js';
import type { readableSessionIds } from '../../audit/session-visibility.js';
import type { ActivityActor } from '../../activity/activity-actor.js';
import type { BindingDeleteCaller } from './binding-tools.js';

/** The helpers the relay tools call in other domains. */
export interface RelayToolReach {
  /** How an escalated call got through: a person's card, or a setting. */
  escalatedGrantFor: typeof escalatedGrantFor;
  /** The caller the gate decided a call for. */
  gateCallerOf: typeof gateCallerOf;
  /** Whether that caller's turn read words from outside the team. */
  readOutside: typeof readOutside;
  /** Count a note sent from a running beat outside `end_beat` (`relay_notify_user`). */
  noteBeatBypass: typeof noteBeatBypass;
  /** Deliver a note on a bound chat, or the person's DorkOS direct message. */
  deliverOverRelay: typeof deliverOverRelay;
  /** Record an agent's note in the inbox, with where it landed. */
  notifyAgentNote: (
    payload: { agentId: string; agentName: string; message: string },
    delivered: RelayDeliveryOutcome
  ) => void;
  /** Which chat session ids a reader may see (`binding_list_sessions`). */
  readableSessionIds: typeof readableSessionIds;
  /**
   * Whether a new chat route starts looser than a route's defaults: the rule
   * `POST /api/relay/bindings` holds for the owner's confirm (`binding_create`).
   */
  bindingCreateRaises: (body: unknown) => boolean;
  /**
   * Who the Activity feed names for a chat route removed (`binding_delete`, and
   * its HTTP door): the verified agent, an unverified token, or the person.
   */
  activityActorOf: (caller: BindingDeleteCaller) => ActivityActor;
}

/**
 * The reach the relay tools were handed.
 *
 * @param deps - The tool dependencies.
 * @throws When nothing is wired, so the tool answers with a refusal.
 */
export function relayReachOf(deps: Pick<AgentToolDeps, 'relayReach'>): RelayToolReach {
  if (!deps.relayReach) throw new Error('The relay tools have nothing wired to reach.');
  return deps.relayReach;
}
