/**
 * Which rows of the permissions list one connected-app action follows, from its stored class and
 * its name. A name that fits one row clearly follows that row. Any other follows every row it could
 * belong to, and the caller takes the strictest of them, so a choice made on one row never covers
 * an action nobody can place.
 *
 * Only names from the Composio catalog mean anything here. A server that picks its own names can
 * call anything a send.
 *
 * @module connector-providers/composio/action-rows
 */
import type { ConnectorOperationClassification } from '../connector-schemas.js';
import { isPlainDelete } from './action-classes.js';
import { normalizeSlug } from './slug.js';

/** The rows an action can follow. Spending is a row of its own beside these. */
export const CONNECTOR_ACTION_ROWS = ['read', 'change', 'send', 'delete'] as const;

/** One of {@link CONNECTOR_ACTION_ROWS}. */
export type ConnectorActionRow = (typeof CONNECTOR_ACTION_ROWS)[number];

/** An action whose arguments say what it does: a raw query can change, send or delete anything. */
const DOES_ANYTHING =
  /(?:^|_)(?:QUERY|QUERIES|MUTATION|GRAPHQL|GRAPH_QL|SQL|RAW|PROXY|EXECUTE|EVAL|SCRIPT|COMMAND|BATCH|BULK)(?:_|$)/;

/** Reviewed names that send or share one thing, once. Anything standing, like a rule, stays off. */
const ONE_SEND_OR_SHARE: ReadonlySet<string> = new Set([
  'GMAIL_FORWARD_MESSAGE',
  'GMAIL_REPLY_TO_THREAD',
  'GMAIL_SEND_DRAFT',
  'GMAIL_SEND_EMAIL',
  'SLACK_CHAT_POST_MESSAGE',
  'SLACK_SCHEDULE_MESSAGE',
  'SLACK_SEND_EPHEMERAL_MESSAGE',
  'SLACK_SEND_MESSAGE',
  'SLACK_SEND_ME_MESSAGE',
  'SLACK_SHARE_REMOTE_FILE',
  'TWITTER_CREATION_OF_A_POST',
  'TWITTER_RETWEET_POST',
  'TWITTER_SEND_A_NEW_MESSAGE_TO_A_USER',
  'TWITTER_SEND_DM_TO_CONVERSATION',
]);

/** Taking a person or a required check off something is not deleting a thing. */
const REMOVES_A_PERSON_OR_CHECK =
  /(?:^|_)(?:USERS?|ATTENDEES?|GUESTS?|MEMBERS?|PARTICIPANTS?|RECIPIENTS?|REVIEWERS?|REVIEW_REQUEST|CHECKS?)(?:_|$)/;

/**
 * The rows one action follows. More than one means the name doesn't settle it: take the strictest.
 *
 * @param action - The app, the action's name in the Composio catalog and its stored class.
 */
export function connectorActionRows(action: {
  toolkit: string;
  operationSlug: string;
  classification: ConnectorOperationClassification;
}): readonly ConnectorActionRow[] {
  const { toolkit, operationSlug, classification } = action;
  if (classification === 'read') return ['read'];
  const slug = normalizeSlug(operationSlug);
  // The spelling rule turns a character it doesn't know into a gap, which could make a word.
  const readable = /^[A-Za-z0-9_-]+$/.test(operationSlug);
  if (!readable || DOES_ANYTHING.test(slug)) return ['change', 'send', 'delete'];
  if (ONE_SEND_OR_SHARE.has(slug)) return ['send'];
  if (classification === 'write') return ['change', 'send'];
  if (isPlainDelete(toolkit, slug) && !REMOVES_A_PERSON_OR_CHECK.test(slug)) return ['delete'];
  return ['send', 'delete'];
}
