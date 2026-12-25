/** Detached recorded-turn policy snapshots for durable hand-off admission. */
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { turnsMarkedNow, turnsOfBoth, type LevelTurns } from './turn-serials.js';
import { stricterLevel } from '@dorkos/shared/permission-semantics';
import { ceilingCarrying, marksHold, mergeMarks, withMarks, type TurnMarks } from './turn-marks.js';

interface CaptureRecord {
  serial: number | undefined;
  eligible: boolean;
  marks: TurnMarks | null;
}
export interface RecordedTurn {
  level: TurnPermissionLevel;
  capture: CaptureRecord;
  /** Which turns the level covers, when they are all one chat's (`turn-serials.ts`). */
  turns?: LevelTurns | undefined;
}
/** A recorded turn as a reader outside `turn-levels` sees it: its capture cannot be rewritten. */
export interface RecordedTurnView {
  readonly level: TurnPermissionLevel;
  readonly capture: Readonly<CaptureRecord>;
}
/**
 * A recorded turn that takes marks now.
 *
 * @param record - The turn.
 * @param marks - The marks it takes.
 */
export function markedNow(record: RecordedTurn, marks: TurnMarks): RecordedTurn {
  return {
    level: withMarks(record.level, marks),
    capture: record.capture,
    turns: turnsMarkedNow(record.turns),
  };
}

/**
 * Two records of one id as one that is no looser than either, with the first's capture.
 *
 * @param record - The record a rename brings.
 * @param held - The record the id holds.
 */
export function stricterTurn(record: RecordedTurn, held: RecordedTurn): RecordedTurn {
  return {
    level: stricterLevel(held.level, record.level),
    capture: record.capture,
    turns: turnsOfBoth(record.turns, held.turns),
  };
}

/** Detached capture-only marks; public level objects retain legacy ownership semantics. */
export function copyCaptureMarks(marks: TurnMarks): TurnMarks | null {
  try {
    return JSON.parse(JSON.stringify(marks)) as TurnMarks;
  } catch {
    return null;
  } // Capture failure must never change legacy runtime behavior.
}

/** Read only a positively current record; returned policy never changes with its source. */
export function captureTransfer(
  record: RecordedTurnView | undefined,
  sessionId: string,
  expectedCurrentSerial: number,
  currentMarks: TurnMarks,
  outsideWords: boolean
) {
  const captured = record?.capture;
  if (
    !captured?.eligible ||
    captured.marks === null ||
    captured.serial !== expectedCurrentSerial ||
    !Number.isSafeInteger(expectedCurrentSerial) ||
    expectedCurrentSerial <= 0
  )
    return { state: 'unknown' as const };
  const marks = mergeMarks(captured.marks, currentMarks);
  const carry = {
    externalAuthor: marks.outsider === true,
    permissionCeiling: ceilingCarrying(marks) ?? null,
    outsider: marksHold(marks),
    teammate: marks.teammate !== undefined && marks.teammate.length > 0,
    outsideWords,
  };
  const snapshot = JSON.parse(
    JSON.stringify({
      state: 'recorded-transfer' as const,
      sessionId,
      turnSerial: captured.serial,
      wordEvidence: 'recorded' as const,
      carry,
    })
  ) as {
    state: 'recorded-transfer';
    sessionId: string;
    turnSerial: number;
    wordEvidence: 'recorded';
    carry: typeof carry;
  };
  const freeze = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  };
  freeze(snapshot);
  return snapshot;
}
