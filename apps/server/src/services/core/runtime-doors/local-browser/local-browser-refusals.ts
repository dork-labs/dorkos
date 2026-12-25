/**
 * What a person is told when the Agent browser refuses one of their controls (DOR-4979 review,
 * DOR-4978): a closed table of fixed sentences, each with the problem code a reader acts on.
 *
 * The browser's own words are written for the agent that drives it, and a few name a page or a
 * site. None of them ever rides in an answer as it is: each refusal maps to one sentence from this
 * table, and a refusal it does not know answers a fallback sentence. The capability mount sends
 * the table's sentences (`says`); the hand routes still in `routes/local-browser*.ts` send the same
 * ones through {@link browserRefusalSentence}.
 *
 * It reads a refusal as plain facts (`code`, `message`): boot hands the doors the one test that
 * tells a browser refusal from any other error (`LocalBrowserDoorDeps.refusalOf`).
 *
 * @module services/core/runtime-doors/local-browser/local-browser-refusals
 */
import { z } from 'zod';
import { PROBLEM_CODES, type ProblemCode } from '@dorkos/shared/problem';

import { logger } from '../../../../lib/logger.js';
import {
  CapabilityToolError,
  type CapabilityHttpErrorStatus,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../../capabilities/declarations/refusal-sentences.js';

/** A browser refusal, as the doors read one: its code and the browser's own sentence. */
export interface BrowserRefusalFacts {
  readonly code: string;
  readonly message: string;
}

/**
 * The browser refusals whose words name a page or a site (a page's title, the host it moved to),
 * and the fixed sentence an answer carries instead. A test fails when a new refusal builds its
 * words from a template and still reaches a person.
 */
const PAGE_WORDED_REFUSALS: Readonly<Record<string, string>> = {
  load_failed: 'The page didn’t load. Read the page again.',
  site_changed: 'The page moved to another site. Check the browser, then try again.',
};

/** The problem codes a browser refusal goes out as: one a reader acts on, or `conflict`. */
type BrowserProblemCode = 'conflict' | 'signing_in' | 'history_refused' | 'precondition_failed';

/**
 * The browser refusals a reader acts on, by the code each goes out as: a sign-in to finish, a
 * Back or Forward the browser would not take, and the page (or the profiles folder) changing since
 * the person last looked. Every other browser refusal is a `conflict`.
 */
const BROWSER_PROBLEM_CODES: Readonly<Record<string, BrowserProblemCode>> = {
  signing_in: 'signing_in',
  history_refused: 'history_refused',
  stale_page: 'precondition_failed',
  history_changed: 'precondition_failed',
  profiles_folder_changed: 'precondition_failed',
};

/**
 * What a person is told for each browser refusal, where the browser's own words are written for
 * the agent that drives it, or say less than a person needs.
 */
const PERSON_WORDS: Readonly<Record<string, string>> = {
  stale_page: 'Page changed. Read it again before continuing.',
  navigation_uncertain: 'Check what happened before continuing.',
  navigation_unreachable: 'Couldn’t reach that site. Check the address and try again.',
  navigation_timed_out: 'That site didn’t respond. Try again in a moment.',
  uncertain: 'Check what happened before continuing.',
  paused: 'Agent paused. Resume when ready.',
  profile_busy: 'Close the Agent browser and finish signing in, then try again.',
  profile_not_found: 'Those sign-ins are already gone. Refresh and try again.',
  sign_ins_partial: 'Some sign-ins couldn’t be cleared. Try again.',
  browser_download: 'Couldn’t download the browser. Check your connection and try again.',
  cancelled: 'Browser setup stopped. Open it again to continue.',
  focus_unavailable: 'This tab stopped responding. Choose it again.',
  handoff_open: 'An agent is waiting on you in this browser. Answer its card first.',
  history_refused: 'DorkOS doesn’t open that page here, so you stayed on this one.',
  no_history: 'There’s no page to go to that way.',
  history_changed: 'The page’s history changed. Try again.',
};

/**
 * Browser refusals whose own words are already written for a person: each of the browser's
 * sentences for that code, shown as it is. Any other sentence under one of these codes answers
 * the fallback, never the browser's text.
 */
const OWN_WORDS: Readonly<Record<string, readonly string[]>> = {
  handoff_ended: ['This handoff already ended.'],
  signing_in: [
    'Finish the sign-in that’s already open.',
    'Close the sign-in window first.',
    'Finish signing in first.',
    'Finish the other sign-in first.',
    'A sign-in window is still open. Ask the person to finish it.',
  ],
  sign_in_failed: [
    'Couldn’t save your sign-in. Open the sign-in window again.',
    'Couldn’t open the sign-in window. Try again.',
  ],
  no_tab: ['Choose the tab your agent should use.', 'Open the website first, then try again.'],
  unsupported: [
    'Choose where the Agent browser opens: in DorkOS or in its own window.',
    'This browser opens in its own window.',
    'Opening the Agent browser in DorkOS needs the desktop app.',
    'Open DorkOS on a computer with a display.',
    'Available on your DorkOS computer.',
    'Restart DorkOS before clearing browser sign-ins.',
  ],
  window_unlabelled: ['Couldn’t open the agent’s window with its orange frame. Try again.'],
  profiles_folder_changed: [
    'Sign-ins weren’t forgotten. Their folder was changed outside DorkOS, so DorkOS left it alone.',
  ],
};

/** Two refusals whose own sentence is one of a few fixed ones, kept as written when it is. */
const OWN_SENTENCES: Readonly<Record<string, { known: readonly string[]; otherwise: string }>> = {
  busy: {
    known: ['Restart DorkOS to finish closing this browser.'],
    otherwise: 'Browser is busy. Wait a moment.',
  },
  browser_storage: {
    known: [
      'Free some space, then open the browser again.',
      'Check folder permissions, then open the browser again.',
    ],
    otherwise: 'Couldn’t save the browser. Check free space and folder permissions.',
  },
};

/** The browser's own sentence while it closes, which a person reads more plainly. */
const STILL_CLOSING = 'The browser is still closing. Wait before opening it again.';

/** What a person reads instead of {@link STILL_CLOSING}. */
const STILL_CLOSING_PERSON = 'The browser is still closing. Wait, then try again.';

/** What an answer says for a browser refusal no sentence here covers. */
const BROWSER_FALLBACK = 'Couldn’t reach the browser. Try again.';

/**
 * The sentence a person reads for one browser refusal: a fixed one from this module's tables,
 * never a page's words, an agent's instructions or a sentence the tables do not hold.
 *
 * @param refusal - The refusal the browser service threw.
 * @returns The sentence for the problem's `detail`.
 */
export function browserRefusalSentence(refusal: BrowserRefusalFacts): string {
  const fixed = PAGE_WORDED_REFUSALS[refusal.code] ?? PERSON_WORDS[refusal.code];
  if (fixed !== undefined) return fixed;
  if (refusal.code === 'busy' && refusal.message === STILL_CLOSING) return STILL_CLOSING_PERSON;
  const own = OWN_SENTENCES[refusal.code];
  if (own) return own.known.includes(refusal.message) ? refusal.message : own.otherwise;
  return OWN_WORDS[refusal.code]?.includes(refusal.message) ? refusal.message : BROWSER_FALLBACK;
}

/**
 * The problem code one browser refusal goes out as.
 *
 * @param refusal - The refusal the browser service threw.
 */
export function browserRefusalCode(refusal: BrowserRefusalFacts): BrowserProblemCode {
  return BROWSER_PROBLEM_CODES[refusal.code] ?? 'conflict';
}

/** One row of the closed table: the problem code and sentence a tool code answers with. */
interface RefusalRow {
  readonly tool: string;
  readonly code: BrowserProblemCode;
  readonly detail: string;
}

/** Every sentence each browser code can answer with, in table order. */
function sentencesByBrowserCode(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (code: string, sentence: string) => {
    const list = out.get(code) ?? [];
    if (!list.includes(sentence)) list.push(sentence);
    out.set(code, list);
  };
  for (const table of [PAGE_WORDED_REFUSALS, PERSON_WORDS])
    for (const [code, sentence] of Object.entries(table)) add(code, sentence);
  add('busy', STILL_CLOSING_PERSON);
  for (const [code, own] of Object.entries(OWN_SENTENCES))
    for (const sentence of [...own.known, own.otherwise]) add(code, sentence);
  for (const [code, sentences] of Object.entries(OWN_WORDS))
    for (const sentence of sentences) add(code, sentence);
  return out;
}

/** The fallback each problem code answers with, by its tool code. */
const FALLBACK_TOOLS: Readonly<Record<BrowserProblemCode, string>> = {
  conflict: 'BROWSER_UNREACHABLE',
  signing_in: 'BROWSER_SIGNING_IN_UNREACHABLE',
  history_refused: 'BROWSER_HISTORY_UNREACHABLE',
  precondition_failed: 'BROWSER_CHANGED_UNREACHABLE',
};

/** The browser's sentences, each with its browser code and tool code. */
const SENTENCE_ROWS = [...sentencesByBrowserCode()].flatMap(([browser, sentences]) =>
  sentences.map((detail, index) => ({
    browser,
    // `BROWSER_<CODE>` for a code's first sentence, then `_2`, `_3`.
    tool: `BROWSER_${browser.toUpperCase()}${index === 0 ? '' : `_${index + 1}`}`,
    code: browserRefusalCode({ code: browser, message: '' }),
    detail,
  }))
);

/** The closed table: every sentence under its own tool code, then each code's fallback. */
const ROWS: readonly RefusalRow[] = [
  ...SENTENCE_ROWS,
  ...Object.entries(FALLBACK_TOOLS).map(([code, tool]) => ({
    tool,
    code: code as BrowserProblemCode,
    detail: BROWSER_FALLBACK,
  })),
];

/** The tool code for one browser code and sentence. */
const TOOL_BY_SENTENCE = new Map(
  SENTENCE_ROWS.map((row) => [`${row.browser}\n${row.detail}`, row.tool] as const)
);

/**
 * The tool error the mount answers for one browser refusal: the table's tool code, whose sentence
 * is the one {@link browserRefusalSentence} gives.
 *
 * @param refusal - The refusal the browser service threw.
 */
function browserToolError(refusal: BrowserRefusalFacts): CapabilityToolError {
  const detail = browserRefusalSentence(refusal);
  const tool =
    TOOL_BY_SENTENCE.get(`${refusal.code}\n${detail}`) ??
    FALLBACK_TOOLS[browserRefusalCode(refusal)];
  return new CapabilityToolError({ code: tool, error: detail });
}

/** The sentence for input that fails a door's schema, as the hand routes said it. */
export const BROWSER_INPUT = 'Check your browser choice and try again.';

/** What any failure answers, as the hand routes said it. */
export const BROWSER_FAILED = 'Couldn’t use the browser. Try again.';

/** The 500 every door documents, in the hand routes' words. */
export const FAILED_500: CapabilityHttpError = {
  description: '`internal_error`: the browser could not be used',
  says: { LOCAL_BROWSER_FAILED: { code: 'internal_error', detail: BROWSER_FAILED } },
};

/** The table, grouped by status, as a door's `httpErrors` documents it. */
function refusalErrors(): Partial<Record<CapabilityHttpErrorStatus, CapabilityHttpError>> {
  const out: Partial<Record<CapabilityHttpErrorStatus, CapabilityHttpError>> = {};
  for (const row of ROWS) {
    const status = PROBLEM_CODES[row.code as ProblemCode].status as CapabilityHttpErrorStatus;
    const entry = out[status] ?? {
      description:
        status === 412
          ? '`precondition_failed`: the page or the profiles folder changed since it was read'
          : '`signing_in`, `history_refused` or `conflict`: the browser cannot do this now',
      says: {},
    };
    out[status] = {
      ...entry,
      says: { ...entry.says, [row.tool]: { code: row.code, detail: row.detail } },
    };
  }
  return out;
}

/**
 * What every browser control documents and answers besides its success: the browser's refusals
 * (409, 412), its input refusal for a check the handler makes (400) and the one failure (500).
 */
export const BROWSER_CONTROL_ERRORS: Partial<
  Record<CapabilityHttpErrorStatus, CapabilityHttpError>
> = {
  400: {
    description: '`invalid_request`: the browser choice is not one the browser takes',
    says: { BROWSER_INPUT: { code: 'invalid_request', detail: BROWSER_INPUT } },
  },
  ...refusalErrors(),
  500: FAILED_500,
};

/**
 * Run one door, answering a browser refusal with its table sentence, a check the handler made
 * with the input sentence, and any other failure it did not refuse on purpose with the hand
 * routes' one sentence. The log gets only the door and the error's class: a browser error's words
 * can quote a page's address with its query.
 *
 * @param id - The door's capability id, for the log.
 * @param run - The door's work.
 * @param refusalOf - Boot's test for a browser refusal; absent, only the one failure answers.
 */
export async function browserAnswer<T>(
  id: string,
  run: () => T | Promise<T>,
  refusalOf?: (error: unknown) => BrowserRefusalFacts | undefined
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    const refusal = refusalOf?.(err);
    if (refusal) throw browserToolError(refusal);
    if (err instanceof z.ZodError)
      throw new CapabilityToolError({ code: 'BROWSER_INPUT', error: BROWSER_INPUT });
    logger.error('[Browser] A human control failed', {
      id,
      error: err instanceof Error ? err.constructor.name : typeof err,
    });
    throw new CapabilityToolError({ code: 'LOCAL_BROWSER_FAILED', error: BROWSER_FAILED });
  }
}
