/**
 * The agent computer's check of one signed rules copy (spec
 * `space-computer-contract` §5.6 and §5.10, step W10, proof G1).
 *
 * The checks run in a fixed order, and the first that fails names the
 * refusal: the label (on the raw bytes, before anything is parsed), the
 * signature against the home key this computer pinned, then the copy's own
 * fields: this computer, an agent its home synced to it (W11), a run it was
 * told to start or may still start, no lower version than it holds, and life
 * left on its own steady clock since the copy arrived. Nothing here touches
 * the disk; the store (`computer-rules.ts`) keeps what passes.
 *
 * @module services/core/session-relay/rules-copy/rules-verifier
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  AGENT_RULES_LABEL_LINE,
  homeKeyLabelLine,
  readRulesCopy,
  type RulesCopy,
  type SignedRulesCopy,
} from '@dorkos/shared/wire/rules';
import { verifyByRawKey } from '../link-signature.js';

/** Why a copy is refused, in the order the checks run. */
export type RulesCopyRefusal =
  /** The first line is not the rules label: nothing past it was read. */
  | 'label'
  /** Not signed by the pinned home key. */
  | 'signature'
  /** Signed, but not a canonical copy for the run its frame names. */
  | 'copy'
  /** For another computer. */
  | 'computer'
  /** For an agent the home has not synced to this computer. */
  | 'agent'
  /** For a run that has ended here. */
  | 'run_ended'
  /** For a run not yet started, while 64 others already wait for theirs. */
  | 'pending_full'
  /** Lower than the version held for the run, or the same version with other rules. */
  | 'version'
  /** Its life ran out on this computer's steady clock before it could be taken. */
  | 'expired';

/** Where a run stands for a new copy. */
export type RunStanding =
  /** Told to start: `turn.start` bound it. */
  | 'bound'
  /** Not started yet, with room in the pending set (or already in it). */
  | 'pending'
  /** Ended here: no copy is taken for it again. */
  | 'ended'
  /** Not started yet, and the pending set is full. */
  | 'full';

/** The copy held for a run: its version and its exact signed text. */
export interface HeldVersion {
  readonly version: number;
  readonly text: string;
}

/** What a check reads. */
export interface RulesCheckContext {
  /** The home key this computer pinned, raw base64url. */
  readonly hubKey: string;
  /** This computer's pinned channel id. */
  readonly computerId: string;
  /** Whether the home synced this agent to this computer. */
  agentSynced(agentId: string): boolean;
  /** Where the run stands. */
  standing(runId: string): RunStanding;
  /** The version held for the run, or `null`. */
  held(runId: string): HeldVersion | null;
  /** When the copy arrived, on the steady clock. */
  readonly arrivedAt: number;
  /** Now, on the same steady clock. */
  readonly now: number;
}

/** The answer each refusal is sent back with. */
export const RULES_COPY_REFUSALS: Record<RulesCopyRefusal, RelayError> = {
  label: { status: 400, code: 'invalid', message: 'That is not a rules copy.' },
  signature: {
    status: 403,
    code: 'forbidden',
    message: 'That rules copy is not signed by the home.',
  },
  copy: { status: 400, code: 'invalid', message: 'That rules copy could not be read.' },
  computer: { status: 403, code: 'forbidden', message: 'That rules copy is for another computer.' },
  agent: { status: 404, code: 'not_found', message: 'That agent is not on this computer.' },
  run_ended: { status: 409, code: 'conflict', message: 'That run has already ended here.' },
  pending_full: {
    status: 429,
    code: 'rate_limited',
    message: 'Too many runs are waiting to start here.',
  },
  version: { status: 409, code: 'conflict', message: 'This computer holds a newer rules copy.' },
  expired: { status: 410, code: 'expired', message: 'That rules copy ran out before it arrived.' },
};

/**
 * Check one signed copy. Never throws.
 *
 * @param signed - The copy as it came: its text and the home's signature.
 * @param context - What the check reads.
 * @returns The copy, or the first check it failed.
 */
export function verifyRulesCopy(
  signed: SignedRulesCopy,
  context: RulesCheckContext
): { ok: true; copy: RulesCopy } | { ok: false; refusal: RulesCopyRefusal } {
  const bytes = new TextEncoder().encode(signed.copy);
  if (homeKeyLabelLine(bytes) !== AGENT_RULES_LABEL_LINE) return refuse('label');
  if (!verifyByRawKey(() => bytes, context.hubKey, signed.signature)) return refuse('signature');
  const read = readRulesCopy(bytes);
  if (!read.ok || read.copy.runId !== signed.runId) return refuse('copy');
  const { copy } = read;
  if (copy.computerId !== context.computerId) return refuse('computer');
  if (!context.agentSynced(copy.agentId)) return refuse('agent');
  const standing = context.standing(copy.runId);
  if (standing === 'ended') return refuse('run_ended');
  if (standing === 'full') return refuse('pending_full');
  const held = context.held(copy.runId);
  if (
    held &&
    (copy.version < held.version || (copy.version === held.version && held.text !== signed.copy))
  ) {
    return refuse('version');
  }
  if (context.now - context.arrivedAt >= copy.lifeMs) return refuse('expired');
  return { ok: true, copy };
}

function refuse(refusal: RulesCopyRefusal): { ok: false; refusal: RulesCopyRefusal } {
  return { ok: false, refusal };
}
