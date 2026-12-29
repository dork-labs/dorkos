/**
 * What DorkOS did to a whole turn that something held: the folders it made
 * read-only as the turn launched, or the turn it stopped when a hold landed
 * while it ran. The computer says which; the words are in one table here, so a
 * Mac's row and the row a home writes for another computer read the same.
 *
 * @module shared/computer-records/held-turn
 */
import { z } from 'zod';
import type { AuditOperation } from '../audit-schemas.js';
import { recordBase } from './base.js';

/**
 * What holds a turn: its outsider mark, the outside-words note, a stranger's hold, background
 * work an earlier limited turn left running, or any other ceiling.
 */
const HELD_TURN_REASONS = ['mark', 'note', 'stranger', 'background', 'limit'] as const;

/** See {@link HELD_TURN_REASONS}. */
export type HeldTurnReason = (typeof HELD_TURN_REASONS)[number];

/** Why a held turn was held, as a line names it. */
export const HELD_TURN_WORDS: Record<HeldTurnReason, string> = {
  mark: 'this turn read words from someone other than you',
  note: 'this turn read words someone passed on from outside your team',
  stranger: 'this turn was started by someone this chat doesn’t know',
  background: 'this turn continues work from an earlier turn that had less permission',
  limit: 'this turn runs with less permission than this chat allows',
};

/** What happened to a held turn as a whole. */
export type HeldTurnEvent =
  | { kind: 'launched'; heldBy: HeldTurnReason; folders: number }
  | { kind: 'stopped'; heldBy: HeldTurnReason };

/** The row's fields that say what happened. */
export interface HeldTurnLine {
  /** A short, stable id for what was done. */
  action: string;
  /** What kind of act it was. */
  operation: AuditOperation;
  /** Whether DorkOS went ahead or refused. */
  outcome: 'ok' | 'refused';
  /** What a person reads. */
  summary: string;
  /** Why, in one fixed line. */
  reason: string;
}

/**
 * The words for one event.
 *
 * @param event - What happened, and what held the turn.
 */
export function heldTurnLine(event: HeldTurnEvent): HeldTurnLine {
  const why = HELD_TURN_WORDS[event.heldBy];
  if (event.kind === 'stopped') {
    return {
      action: 'runtime.held_turn_stopped',
      operation: 'execute',
      outcome: 'refused',
      summary: 'Stopped this turn',
      reason: `Stopped: ${why} while it ran. From the next turn, folders whose code runs without asking are read-only.`,
    };
  }
  const folders = `${event.folders} ${event.folders === 1 ? 'folder' : 'folders'}`;
  return {
    action: 'runtime.held_folders',
    operation: 'modify',
    outcome: 'ok',
    summary: `Made ${folders} read-only for this turn`,
    reason: `Read-only: ${folders} whose code runs without asking, because ${why}.`,
  };
}

/** One such event on another computer, on the turn's own run. */
export const HeldTurnRecordSchema = z.strictObject({
  ...recordBase('held_turn'),
  event: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('launched'),
      heldBy: z.enum(HELD_TURN_REASONS),
      folders: z.number().int().min(0).max(1_000_000),
    }),
    z.strictObject({ kind: z.literal('stopped'), heldBy: z.enum(HELD_TURN_REASONS) }),
  ]),
});
