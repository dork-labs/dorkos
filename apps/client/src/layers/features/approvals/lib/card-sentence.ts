/**
 * The sentence under an approval card's title, less what the card draws elsewhere.
 *
 * @module features/approvals/lib/card-sentence
 */
import { redactSecretsInText, type RequestField } from '@dorkos/shared/approval-request';
import { OUTSIDE_WORDS_SUMMARY_NOTE, type PendingApproval } from '@dorkos/shared/approval-schemas';
import type { RequestText } from '../model/use-request-text';

/** A string as the server writes it in a sentence: quoted and escaped. */
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';

/** One `name: value` pair, as the server writes it, and what comes after it. */
const PAIR = new RegExp(
  `^([\\w.\\-[\\]]+): (${QUOTED}|yes|no|not set|details|\\d+ items?|-?\\d[\\d.e+-]*)(?:, |$)`
);

/** Who asked, before what they want to run. */
const ASKER = new RegExp(`^(?:An unidentified caller|${QUOTED}) `);

/** JSON text as a value, or `undefined` when it is not JSON. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The text the request box draws for an argument, a nested one (`options.purge`) included. */
function textInBox(fields: readonly RequestField[], name: string): string | undefined {
  const whole = fields.find((field) => field.name === name);
  if (whole) return whole.value;
  const [top, ...path] = name.split('.');
  const outer = fields.find((field) => field.name === top);
  if (!outer || path.length === 0) return undefined;
  const value = path.reduce<unknown>(
    (at, key) =>
      at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined,
    parsed(outer.value)
  );
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Whether a value in the sentence says no more than the box's own text for it. */
function saidInBox(shown: string, text: string | undefined): boolean {
  // The box lists every argument sent, so one it lacks was not.
  if (text === undefined) return shown === 'not set';
  if (shown.startsWith('"')) {
    const words = parsed(shown);
    if (typeof words !== 'string') return false;
    // The sentence hides a long hex run the box shows.
    const said = redactSecretsInText(text);
    return words === said || (words.endsWith('…') && said.startsWith(words.slice(0, -1)));
  }
  if (shown === 'yes') return text === 'true';
  if (shown === 'no') return text === 'false';
  if (shown === 'not set') return text === 'null';
  const value = parsed(text);
  if (shown === 'details') return value !== null && typeof value === 'object';
  if (/ items?$/.test(shown)) return Array.isArray(value) && value.length === parseInt(shown, 10);
  return shown === text;
}

/** The pairs of a clause the box doesn't hold, or `undefined` when it isn't all pairs. */
function pairsNotInBox(
  clause: string,
  fields: readonly RequestField[],
  subject: PendingApproval['subject']
): string[] | undefined {
  const left: string[] = [];
  for (let rest = clause; rest !== '';) {
    const pair = PAIR.exec(rest);
    if (!pair) return undefined;
    const [all, name, shown] = pair as unknown as [string, string, string];
    const named = subject?.kind === name && JSON.stringify(subject.label) === shown;
    if (!named && !saidInBox(shown, textInBox(fields, name))) left.push(`${name}: ${shown}`);
    rest = rest.slice(all.length);
  }
  return left;
}

/** The arguments of the server's standard sentence, or `undefined` for any other sentence. */
function argumentsOfSentence(
  sentence: string,
  { capabilityTitle, source }: PendingApproval
): string | undefined {
  const asker = ASKER.exec(sentence);
  if (!asker) return undefined;
  // An extension's title and name are quoted as values are.
  const runs = source
    ? `wants to run ${JSON.stringify(capabilityTitle)} from ${JSON.stringify(source.name)}`
    : `wants to run "${capabilityTitle}"`;
  const after = sentence.slice(asker[0].length);
  if (!after.startsWith(runs)) return undefined;
  const clause = after.slice(runs.length);
  if (clause === '') return '';
  return clause.startsWith(' with ') ? clause.slice(' with '.length) : undefined;
}

/**
 * The sentence a card draws under its title.
 *
 * Once the request is on the card whole, an argument it holds is not said a
 * second time, shortened, above it. Anything the box doesn't hold stays, and a
 * sentence in any other form stays as it came.
 *
 * @param approval - The approval, as the card draws it.
 * @param text - The request text behind it.
 * @returns The sentence, or `undefined` when the card already says all of it.
 */
export function cardSentence(approval: PendingApproval, text: RequestText): string | undefined {
  const { subject, serviceAction, markReason, otherArguments } = approval;
  // A card that says why it asks says it once: the note a package card's summary opens with goes.
  const summary =
    markReason && approval.summary.startsWith(OUTSIDE_WORDS_SUMMARY_NOTE)
      ? approval.summary.slice(OUTSIDE_WORDS_SUMMARY_NOTE.length)
      : approval.summary;
  const whole = approval.answerNeedsStepUp || !(serviceAction || subject);
  if (!whole && serviceAction) return undefined;
  const sentence = whole ? summary : otherArguments;
  if (sentence === undefined || text.state !== 'ready') return sentence;
  const clause = whole ? argumentsOfSentence(sentence, approval) : sentence;
  const left = clause === undefined ? undefined : pairsNotInBox(clause, text.fields, subject);
  return left ? left.join(', ') || undefined : sentence;
}
