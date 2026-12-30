/**
 * Where a card's request text is, decided in one place for every card.
 *
 * {@link requestTextOf} answers `on-card` only when the card holds every
 * argument whole. Anything it can't show is kept beside the card as JSON parts
 * (`stored`). Over the limit it is `too-long`, and a card that needs a text it
 * was raised without is `missing`; neither can be allowed
 * (`cannotAllowCard`, `approval-completeness.ts`).
 *
 * @module services/core/approvals/request-text/whole-request
 */
import { splitRequestText, type RequestField } from '@dorkos/shared/approval-request';
import {
  APPROVAL_FULL_DETAIL_MAX_LENGTH,
  type ApprovalRequestText,
} from '@dorkos/shared/approval-schemas';
import {
  APPROVAL_TOKEN_ARGUMENT,
  quoteSummaryValue,
  redactSecretsInText,
} from '@dorkos/shared/approval-text';
import { isSecretInputKey } from '@dorkos/shared/capabilities';
import {
  sweptField,
  sweptRequestFields,
  type RequestSweepRules,
} from '../../../../lib/approvals/request-sweep.js';

/** The whole request behind a card, as whoever raises it knows it. */
export interface WholeRequest {
  /** Every argument the approval is bound to, by name. */
  arguments: Readonly<Record<string, unknown>>;
  /** Which rules decide what is a secret. Ordinary unless the call is a connected app's. */
  rules?: RequestSweepRules;
  /**
   * A text this card can't be answered without: a setup card's own, already
   * swept. Blank or absent makes the request `missing`.
   */
  needs?: { name: string; text: string | undefined };
  /** Text the card shortened that is in no argument, whole. */
  besides?: readonly RequestField[];
  /**
   * What the card's sentence lists, for a card written by the standard sentence
   * alone. Absent claims nothing, so any argument is then kept beside the card.
   */
  sentence?: {
    /** The top-level arguments it lists; absent lists every one not named as a secret. */
    fields?: readonly string[];
    /** The argument the card shows as its subject's id. */
    subjectField?: string;
  };
}

/** The columns of a new row the decision reads. */
interface CardTexts {
  summary: string;
  detail: string | null;
  otherArguments: string | null;
  subjectId: string | null;
}

/** What the request-text columns hold. */
interface StoredRequestText {
  requestText: ApprovalRequestText;
  fullDetail: string | null;
}

/** Names for texts that are no argument. A space keeps them apart from an argument's name. */
const WHOLE_SUMMARY = 'Full summary';
const WHOLE_DETAIL = 'Full details';

/** An argument name the sentence writes as it is. */
const PLAIN_ARGUMENT_NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** Whether text reads on a card exactly as it is: no hidden character, no long blank run. */
function readsAsWritten(text: string): boolean {
  return splitRequestText(text).every((segment) => 'text' in segment);
}

/**
 * Whether the standard sentence writes a value whole: not cut, and nothing in it hidden.
 *
 * @param value - An argument's value, or a value from an action's own view.
 */
export function writtenWhole(value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string' || !readsAsWritten(value)) return false;
  return quoteSummaryValue(value) === JSON.stringify(value);
}

/** Whether the card shows one argument whole. */
function argumentOnCard(
  name: string,
  value: unknown,
  { sentence }: WholeRequest,
  card: CardTexts
): boolean {
  if (typeof value === 'string' && value === card.detail && readsAsWritten(value)) return true;
  if (!sentence) return false;
  if (name === sentence.subjectField && card.subjectId !== null) return value === card.subjectId;
  // The sentence drops punctuation from a name and cuts it at 40 characters.
  if (!PLAIN_ARGUMENT_NAME.test(name)) return false;
  const listed = sentence.fields ? sentence.fields.includes(name) : !isSecretInputKey(name);
  return listed && writtenWhole(value);
}

/**
 * Decide where a card's request text is, and what is kept of it.
 *
 * @param whole - The whole request, from whoever raises the card.
 * @param asked - The card's texts as they were handed over, before any cut.
 * @param card - The card's texts as the row holds them.
 * @param cardIsWhole - Set for a card another rule already rebuilt and found whole.
 * @returns The two columns to store.
 */
export function requestTextOf(
  whole: WholeRequest | undefined,
  asked: { summary: string; detail?: string; otherArguments?: string },
  card: CardTexts,
  cardIsWhole = false
): StoredRequestText {
  // A raiser that says nothing about its request can't be shown to have put it on the card.
  if (!whole) return { requestText: 'missing', fullDetail: null };
  const { needs } = whole;
  if (needs && !needs.text?.trim()) return { requestText: 'missing', fullDetail: null };
  if (cardIsWhole) return { requestText: 'on-card', fullDetail: null };

  const sent = Object.entries(whole.arguments).filter(
    ([name, value]) => name !== APPROVAL_TOKEN_ARGUMENT && value !== undefined
  );
  const { rules = 'ordinary' } = whole;
  // A connected app's part would be hidden again, so its card misses nothing by hiding it.
  const asKept = (text: string) => (rules === 'connected-app' ? redactSecretsInText(text) : text);
  const besides: RequestField[] = [...(whole.besides ?? [])];
  if (card.summary !== asKept(asked.summary)) {
    besides.push({ name: WHOLE_SUMMARY, value: asked.summary });
  }
  // The columns are only ever swept and cut, so any difference is something the card can't show.
  const detailCut =
    asked.detail !== undefined &&
    card.detail !== asked.detail &&
    card.detail !== asKept(asked.detail);
  const kept = [needs?.text, ...sent.map(([, value]) => value)];
  if (detailCut && !kept.includes(asked.detail)) {
    besides.push({ name: WHOLE_DETAIL, value: asked.detail! });
  }
  const restCut =
    asked.otherArguments !== undefined && card.otherArguments !== asKept(asked.otherArguments);

  if (
    !needs &&
    besides.length === 0 &&
    !detailCut &&
    !restCut &&
    sent.every(([name, value]) => argumentOnCard(name, value, whole, card))
  ) {
    return { requestText: 'on-card', fullDetail: null };
  }
  const fields = [
    ...sweptRequestFields(whole.arguments, rules),
    ...(needs?.text ? [sweptField({ name: needs.name, value: needs.text }, rules)] : []),
    ...besides.map((field) => sweptField(field, rules)),
  ];
  const text = JSON.stringify(fields);
  return text.length > APPROVAL_FULL_DETAIL_MAX_LENGTH
    ? { requestText: 'too-long', fullDetail: null }
    : { requestText: 'stored', fullDetail: text };
}

/**
 * An input as named arguments. Anything but an object is one argument, `input`.
 *
 * @param input - The parsed input a call carries.
 */
export function argumentsOf(input: unknown): Readonly<Record<string, unknown>> {
  if (input === undefined || input === null) return {};
  return typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : { input };
}
