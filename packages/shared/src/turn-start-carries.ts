/**
 * What a protected source's start carries beside its words (spec
 * `turns-survive-restarts` §4.7, "A protected source's start through the
 * port", T11b, DOR-5500).
 *
 * A protected source (a connection's event, a decided connection request, a
 * room hand-off's ending, a page's events) is claimed on the space side when
 * its run is let go. Nothing of the source crosses the port: no receipt id, no
 * source id, no queue row. What the turn needs beside its words crosses as the
 * typed fields here.
 *
 * Kept in its own file so `turn-port.ts` does not grow (`computer-side-starts-alone`
 * §5): `turn-port.ts` spreads {@link protectedStartFields} into its caller fields.
 *
 * @module shared/turn-start-carries
 */
import { z } from 'zod';
import type { TurnPermissionBound, TurnPermissionCeiling } from './agent-runtime.js';
import { CanvasChannelDocEventsContextSchema } from './canvas-channel-schemas.js';

/**
 * A room hand-off's carry, as its claim answered it: what the drafting chat's
 * turn carried, joined into the turn that reports the hand-off's ending. The
 * same type as the server's `AsideCarry`, which aliases it.
 */
export interface ProtectedHandoffCarry {
  /** Whether a stranger's words reached the chat the draft came from. */
  externalAuthor: boolean;
  /** The loosest level the turn may run at, carrying the drafting chat's marks. */
  permissionCeiling?: TurnPermissionCeiling;
  /** Set when a teammate's words reached that chat. */
  teammate?: true;
  /** Set when that chat's turn carries a mark that holds. */
  outsider?: true;
  /** Set when that chat had read words from outside the team. */
  outsideWords?: true;
}

/**
 * Join the carries one seat turn answers to: every actual bound and flag, unioned. Outside
 * words themselves create no permission cap. Pure, so the hand-off envelope's decoder and the
 * computer's dispatch both use it without a runtime import (DOR-3816).
 *
 * @param values - The carries to join.
 */
export function joinSeatCarry(...values: readonly ProtectedHandoffCarry[]): ProtectedHandoffCarry {
  const bounds = values.flatMap((v): TurnPermissionBound[] =>
    v.permissionCeiling === undefined
      ? []
      : Array.isArray(v.permissionCeiling)
        ? [...(v.permissionCeiling as readonly TurnPermissionBound[])]
        : [v.permissionCeiling as TurnPermissionBound]
  );
  return {
    externalAuthor: values.some((v) => v.externalAuthor),
    ...(bounds.length ? { permissionCeiling: bounds } : {}),
    ...(values.some((v) => v.outsider) ? { outsider: true as const } : {}),
    ...(values.some((v) => v.outsideWords) ? { outsideWords: true as const } : {}),
    ...(values.some((v) => v.teammate) ? { teammate: true as const } : {}),
  };
}

/**
 * The start fields a protected source's turn carries. Spread into the port's
 * caller fields; the ceiling schema is handed in so this file does not import
 * `turn-port.ts`.
 *
 * - `protectedWords`: the words are a protected source's, claimed on the space
 *   side. Only the server sets it (the acceptance service's save and its boot
 *   upgrade): the space face's `start()` refuses a caller's start that carries
 *   it. Where it is set, the words are kept off `turn_start`, no runtime hold is
 *   offered, an approval never waits on a person, the start is never a
 *   composer's and never the owner's own send.
 * - `handoffCarry`: a room hand-off's carry, as its claim answered it.
 * - `docEvents`: a page's events, as its claim rebuilt them, for the turn's
 *   context. Only the server sets it, at hand-over: `start()` refuses it like
 *   `protectedWords`, and it is never saved with the run's start.
 *
 * @param ceiling - The port's turn ceiling schema.
 */
export function protectedStartFields(ceiling: z.ZodType<TurnPermissionCeiling>) {
  return {
    protectedWords: z.literal(true).optional(),
    handoffCarry: z
      .strictObject({
        externalAuthor: z.boolean(),
        permissionCeiling: ceiling.optional(),
        teammate: z.literal(true).optional(),
        outsider: z.literal(true).optional(),
        outsideWords: z.literal(true).optional(),
      })
      .optional(),
    docEvents: CanvasChannelDocEventsContextSchema.optional(),
  };
}

/** The source kinds whose runs are protected: a run's `source_ref` kind. */
export const PROTECTED_SOURCE_KINDS = ['private-receipt', 'doc-batch'] as const;

// Who started the chain a turn belongs to (DOR-5645, Security's ruling B2): `team` when the
// owner's own words or our own agents' words on the owner's chain started it, `stranger` when
// somebody outside the team did, `unknown` when DorkOS cannot prove either. The server records it
// as each turn starts (`turn-start-marks.ts`); only the Linear allowance reads it.

/** Who started a turn's chain. */
export type ChainOrigin = 'stranger' | 'team' | 'unknown';

/**
 * The strictest of several origins: any `stranger` wins, then any `unknown`. `team` only when
 * every one is `team`, and never for none at all.
 *
 * @param origins - The origins to combine.
 */
export function strictestOrigin(origins: Iterable<ChainOrigin>): ChainOrigin {
  let seen = false;
  let unknown = false;
  for (const origin of origins) {
    if (origin === 'stranger') return 'stranger';
    if (origin === 'unknown') unknown = true;
    seen = true;
  }
  return seen && !unknown ? 'team' : 'unknown';
}

// A room seat's required launch (spec `computer-side-starts-alone` §5.8, C19): the space side
// stores it (`rooms/reseat/required-launch-store.ts`, which validates it with its own schema) and
// the computer reads it at a turn's start and launch.

/** Positively established previous-turn launch authority, without credentials. */
export interface RecoveryAuthority {
  runtime: 'claude-code';
  root: string;
  accountId: string | null;
  inference: 'credits' | 'own-account';
  billing: 'subscription' | 'per-token';
}

/** Immutable identity used by the common mover's publication transaction. */
export interface RecoveryLaunchInput extends RecoveryAuthority {
  id: string;
  destinationSessionId: string;
  sourceSessionId: string;
  sourceDispatchId: string;
  startSeq: number;
  endSeq: number;
  roomId: string;
  authorId: string;
}

/** A validated launch restriction, including lifecycle state. */
export interface RequiredRoomLaunch extends RecoveryLaunchInput {
  state: 'pending' | 'settled' | 'refused';
}

// A failed room chat's record (DOR-4626): the space side keeps it (`rooms/reseat/failed-seat-ledger.ts`,
// which validates it with its own schema) and Claude Code reads it to offer the one recovery.

/** What the server saw when a room chat's turn failed, with nothing a caller supplied. */
export interface FailedSeatRecord {
  dispatchId: string;
  entryId: string;
  root: string;
  inference: 'credits' | 'own-account';
  billing: 'subscription' | 'per-token';
  /** The failed turn's carry, its level joined into the ceiling. */
  carry: ProtectedHandoffCarry & {
    permissionCeiling: NonNullable<ProtectedHandoffCarry['permissionCeiling']>;
  };
}
