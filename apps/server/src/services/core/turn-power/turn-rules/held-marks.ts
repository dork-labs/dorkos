/**
 * What a turn's rules object says about its marks, read from the space's own stores (Security's
 * ruling A on C23b part 3): the marks of its latest recorded turn, the outside-words note, a read
 * the "Outside text" switch let through (or a draft from a chat it let one through in), and the
 * wider test the status reads use.
 *
 * Read twice in a run's life. When the object is built, a store that cannot be read throws, so the
 * send is refused (C2). When a mark lands while the turn runs, one that cannot be read counts as
 * marked, since the turn cannot be unstarted.
 *
 * @module services/core/turn-power/turn-rules/held-marks
 */
import type { TurnRulesRaise } from '@dorkos/shared/turn-rules';
import {
  chatLaunchedByStranger,
  postsLetThroughDraft,
  readChatOutsideWords,
  readTurnLetThrough,
} from '../chat-outside-words.js';
import { readRoomTurnWords } from '../outside-words.js';
import { lastTurnLevelOf, marksOf } from '../turn-levels.js';
import { lateMarksOf, type LateMarks } from '../running-turn-marks.js';
import {
  marksOfLevel,
  mergeMarks,
  NO_MARKS,
  teammateOrigins,
  type TurnMarks,
} from '../turn-marks.js';

/** Any id's answer, the strictest of them. */
function anyOf(answers: readonly (boolean | 'unreadable')[]): boolean | 'unreadable' {
  if (answers.includes('unreadable')) return 'unreadable';
  return answers.includes(true);
}

/** The marks as the rules object carries them. */
function heldForm(marks: TurnMarks): TurnRulesRaise['marks'] {
  return {
    outsider: marks.outsider === true,
    teammate: teammateOrigins(marks).map((origin) => ({ ...origin })),
  };
}

/** What the stores say now, with what could not be read left as it is. */
function readMarks(ids: readonly string[], home: string | undefined) {
  return {
    marks: ids.map((id) => marksOf(id, home)).reduce(mergeMarks, NO_MARKS),
    note: anyOf(ids.map(readRoomTurnWords)),
    letThrough: anyOf(ids.map((id) => readTurnLetThrough(id, home))),
    chatRead: anyOf(ids.map((id) => readChatOutsideWords(id, home))),
  };
}

/**
 * {@link readMarks} as a clean turn will leave the stores once it starts: without what the chat's
 * earlier turns read, which that start ends, but with a mark that landed after the last one let go.
 */
function readCleanMarks(ids: readonly string[]) {
  const late = ids.map(lateMarksOf);
  const levels = ids.map(lastTurnLevelOf);
  const marks = [
    ...levels.map((level) => (level ? marksOfLevel(level) : NO_MARKS)),
    ...late.map((one) => one?.marks ?? NO_MARKS),
  ].reduce(mergeMarks, NO_MARKS);
  const note = anyOf(ids.map(readRoomTurnWords));
  return {
    marks,
    note,
    letThrough: anyOf([
      late.some((one) => one?.letThrough === true),
      ...ids.map(postsLetThroughDraft),
    ]),
    chatRead: anyOf([marks.outsider === true, note, ...ids.map(chatLaunchedByStranger)]),
  };
}

/**
 * A turn's marks as its rules object is built.
 *
 * @param ids - Every id the turn's chat goes by.
 * @param home - The turn's agent's home, when it runs as one.
 * @param cleanStart - Whether it is a clean turn elsewhere that has not started: what its chat
 *   read before still stands in the stores, and ends as it starts.
 * @throws When a store that holds one of them cannot be read: the send is refused.
 */
export function marksAtBuild(
  ids: readonly string[],
  home: string | undefined,
  cleanStart = false
): Pick<TurnRulesRaise, 'outsideText'> & { marks: TurnMarks } {
  const { marks, ...read } = cleanStart ? readCleanMarks(ids) : readMarks(ids, home);
  const { note, letThrough, chatRead } = read;
  if (note === 'unreadable' || letThrough === 'unreadable' || chatRead === 'unreadable') {
    throw new Error('What outside words this chat holds could not be read.');
  }
  return { marks, outsideText: { note, letThrough, chatRead } };
}

/**
 * A running turn's marks as the stores say now, for a raise; what cannot be read counts as marked.
 *
 * @param ids - Every id the turn's chat goes by.
 * @param home - The turn's agent's home, when it runs as one.
 * @param landed - What just landed on the chat, added even when no store kept it.
 */
export function marksNow(
  ids: readonly string[],
  home: string | undefined,
  landed: LateMarks = { marks: NO_MARKS, letThrough: false }
): Omit<TurnRulesRaise, 'heldTools'> {
  try {
    const { marks, note, letThrough, chatRead } = readMarks(ids, home);
    return {
      marks: heldForm(mergeMarks(marks, landed.marks)),
      outsideText: {
        note: note !== false,
        letThrough: letThrough !== false || landed.letThrough,
        chatRead: chatRead !== false || landed.marks.outsider === true,
      },
    };
  } catch {
    return {
      marks: { outsider: true, teammate: [] },
      outsideText: { note: true, letThrough: true, chatRead: true },
    };
  }
}
