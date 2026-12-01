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
import type { TurnPermissionCeiling } from './agent-runtime.js';
import { CanvasChannelDocEventsContextSchema } from './canvas-channel-schemas.js';

/**
 * A room hand-off's carry, as its claim answered it: what the drafting chat's
 * turn carried, joined into the turn that reports the hand-off's ending. The
 * same fields as the server's `AsideCarry`.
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
