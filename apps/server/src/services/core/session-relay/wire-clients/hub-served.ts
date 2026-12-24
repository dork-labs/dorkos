/**
 * The home requests an agent computer serves from its own stores, beside the
 * reads (spec `space-computer-contract` §5.5 and §5.6): an agent's facts
 * (`agents.sync`, W11), the rules copy (`rules.put`, `rules.drop`, W10) and
 * the whole start of a turn (`turn.start` under `turn.start.run`, W15), and
 * its stop, a person's answer and the end of chats (W16), and an agent's
 * pause and resume and the config notice (W19).
 * Each is handed over only once both sides agreed its feature; otherwise the
 * home is answered with the feature it needs, and the connection stays.
 *
 * @module services/core/session-relay/wire-clients/hub-served
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  AGENTS_SYNC_LAUNCH_FEATURE,
  AgentsSyncRequestFrameSchema,
  isAgentsSyncRemove,
  type AgentsSyncRequestFrame,
} from '@dorkos/shared/wire/agents';
import { wireFeatureRefusal, type AgentComputerFeature } from '@dorkos/shared/wire/features';
import { PauseConfigFrameSchema, type PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import { RulesRequestFrameSchema, type RulesRequestFrame } from '@dorkos/shared/wire/rules';
import {
  TurnControlFrameSchema,
  TurnStartFrameSchema,
  type TurnRequestFrame,
} from '@dorkos/shared/wire/turns';
import {
  ComputerStatusAnswerSchema,
  statusAnswerFieldOutsideAgreed,
  type ComputerStatusAnswer,
} from '@dorkos/shared/wire/status';

/** A home request served from this computer's own stores. */
export type ServedRequest =
  /**
   * An agent's facts, or their removal, for the computer's copies (W11), and
   * whether a put's answer carries the launch facts.
   */
  | { kind: 'agents'; frame: AgentsSyncRequestFrame; launch: boolean }
  /** A rules copy, or its end, for the computer's copies (W10). */
  | { kind: 'rules'; frame: RulesRequestFrame }
  /**
   * A turn's whole start, after its rules copy (W15); or its stop, a person's
   * answer to one of its asks, or the end of chats (W16); or an agent's pause
   * or resume, or the config notice, for the computer face (W19).
   */
  | { kind: 'turn'; frame: TurnRequestFrame | PauseConfigFrame };

/** What {@link servedRequest} comes to: a request to serve, or an error to answer. */
export type ServedRead = ServedRequest | { kind: 'refuse'; id: string; error: RelayError };

/**
 * Route one home request this computer serves from its stores, or `null`
 * when its op is not one of them.
 *
 * - `agents.sync`: a remove once `agents.sync` is agreed, a put only with
 *   `agents.sync.facts` too. A put without facts is refused: the computer
 *   keeps only what the allow list names.
 * - `rules.put`, `rules.drop`: once `rules.copy` is agreed.
 * - `turn.start`: only in its whole form, once `turn.start.run` is agreed.
 * - `turn.stop`, `turn.answer`, `sessions.end`: each once its own feature is
 *   agreed (W16). A pin whose role is `computer` never gets here: it decodes
 *   only the chat frames, and closes on any of these.
 * - `agent.pause`, `agent.resume`: once `agent.pause` is agreed;
 *   `config.changed` once its own feature is (W19).
 *
 * @param agreed - The features both sides agreed.
 * @param frame - The request frame, decoded by the home-to-computer schema.
 */
export function servedRequest(
  agreed: readonly AgentComputerFeature[],
  frame: { id: string; request: { op: string } }
): ServedRead | null {
  const op = frame.request.op;
  const refuse = (feature: AgentComputerFeature): ServedRead => ({
    kind: 'refuse',
    id: frame.id,
    error: wireFeatureRefusal(feature),
  });
  if (op === 'rules.put' || op === 'rules.drop') {
    if (!agreed.includes('rules.copy')) return refuse('rules.copy');
    const rules = RulesRequestFrameSchema.safeParse(frame);
    return rules.success ? { kind: 'rules', frame: rules.data } : refuse('rules.copy');
  }
  if (op === 'turn.start') {
    if (!agreed.includes('turn.start.run')) return refuse('turn.start.run');
    const start = TurnStartFrameSchema.safeParse(frame);
    return start.success ? { kind: 'turn', frame: start.data } : refuse('turn.start.run');
  }
  if (op === 'turn.stop' || op === 'turn.answer' || op === 'sessions.end') {
    if (!agreed.includes(op)) return refuse(op);
    const control = TurnControlFrameSchema.safeParse(frame);
    return control.success ? { kind: 'turn', frame: control.data } : refuse(op);
  }
  if (op === 'agent.pause' || op === 'agent.resume' || op === 'config.changed') {
    const feature = op === 'config.changed' ? 'config.changed' : 'agent.pause';
    if (!agreed.includes(feature)) return refuse(feature);
    // Strict: a view with one key it does not name is refused whole (W19 condition 5).
    const control = PauseConfigFrameSchema.safeParse(frame);
    return control.success ? { kind: 'turn', frame: control.data } : refuse(feature);
  }
  if (op !== 'agents.sync') return null;
  if (!agreed.includes('agents.sync')) return refuse('agents.sync');
  const sync = AgentsSyncRequestFrameSchema.safeParse(frame);
  if (!sync.success) return refuse('agents.sync.facts');
  if (!isAgentsSyncRemove(sync.data.request) && !agreed.includes('agents.sync.facts')) {
    return refuse('agents.sync.facts');
  }
  return { kind: 'agents', frame: sync.data, launch: agreed.includes(AGENTS_SYNC_LAUNCH_FEATURE) };
}

/**
 * The renewals a status answer carries, `[]` with none, or `null` when the
 * answer carries them without `rules.copy` agreed: such an answer is refused
 * like any frame outside the agreement.
 *
 * @param body - The checked status answer.
 * @param agreed - The features both sides agreed.
 */
export function statusRenewals(
  body: unknown,
  agreed: readonly string[]
): NonNullable<ComputerStatusAnswer['renewals']> | null {
  const answer = ComputerStatusAnswerSchema.safeParse(body);
  if (!answer.success) return [];
  if (statusAnswerFieldOutsideAgreed(answer.data, agreed) !== null) return null;
  return answer.data.renewals ?? [];
}
