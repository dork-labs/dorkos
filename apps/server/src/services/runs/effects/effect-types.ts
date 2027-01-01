/**
 * The outbox's shapes (spec `turns-survive-restarts` §6.1, §6.2): an effect as
 * the store answers it, a new one, a lease, and the row-to-effect read. Its own
 * module so the store stays its writes; `effect-store.ts` re-exports the types.
 *
 * @module services/runs/effects/effect-types
 */
import { TERMINAL_TURN_EFFECT_STATES, type TurnEffectRow } from '@dorkos/db';

/**
 * How long a notice to a person may still be told (§6.2). Kept here, not with
 * its handler: the notification registry reads the notices as it loads, and
 * the handler loads the registry.
 */
export const NOTIFY_PERSON_NOT_AFTER_MS = 24 * 60 * 60 * 1000;

/** A kind of follow-up work (§6.2). */
export type EffectKind = TurnEffectRow['kind'];

/** How safe an effect is to run twice (§6.2). */
type EffectDelivery = TurnEffectRow['delivery'];

/** An effect's state (§6.1). */
export type EffectState = TurnEffectRow['state'];

/** The states an effect never leaves. */
export type TerminalEffectState = (typeof TERMINAL_TURN_EFFECT_STATES)[number];

/** An effect as the store answers it. */
export interface TurnEffect {
  id: string;
  kind: EffectKind;
  key: string;
  runId: string | null;
  sessionId: string | null;
  /** The parsed `payload_json`; each kind's handler reads its own shape. */
  payload: unknown;
  delivery: EffectDelivery;
  state: EffectState;
  availableAt: number;
  notAfter: number | null;
  leaseOwner: string | null;
  leaseUntil: number | null;
  attempts: number;
  /** The parsed `outcome`, when the effect has one. */
  outcome: unknown;
  createdAt: string;
  settledAt: string | null;
}

/** What {@link EffectStore.insert} needs. */
export interface NewEffect {
  kind: EffectKind;
  /** The idempotency key: a second insert of the same key is ignored. */
  key: string;
  runId?: string;
  sessionId?: string;
  /** References and fixed DorkOS copy only (§6.1). */
  payload: unknown;
  delivery: EffectDelivery;
  /** Epoch ms; not before. Defaults to now. */
  availableAt?: number;
  /** Epoch ms; required on every kind but `start_turn` (§6.1). */
  notAfter: number | null;
}

/** Read stored JSON, degrading an unreadable value to `null`. */
function parseJson(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

/**
 * A stored row as the store answers it.
 *
 * @param row - The row.
 */
export function toEffect(row: TurnEffectRow): TurnEffect {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    runId: row.runId,
    sessionId: row.sessionId,
    payload: parseJson(row.payloadJson),
    delivery: row.delivery,
    state: row.state,
    availableAt: row.availableAt,
    notAfter: row.notAfter,
    leaseOwner: row.leaseOwner,
    leaseUntil: row.leaseUntil,
    attempts: row.attempts,
    outcome: parseJson(row.outcome),
    createdAt: row.createdAt,
    settledAt: row.settledAt,
  };
}

/** A lease, as the worker that holds it names it. */
export interface EffectLease {
  /** The effect. */
  id: string;
  /** The boot epoch holding it. */
  owner: string;
}
