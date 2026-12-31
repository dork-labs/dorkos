/**
 * Reads one Linear answer about where an issue or comment is synced, or any of a team's newest
 * issues. Linear lists every outside copy in `syncedWith`, and a comment's outside thread in
 * `externalThread`. This turns one answer into exactly one of three:
 *
 * - **not synced**: the thing asked about came back, with no error, and every field was there and
 *   empty (`[]` or `null`). A team with no issues at all is not synced;
 * - **synced**: any entry of any service;
 * - **can't tell**: everything else.
 *
 * It keeps a service's name or an error's code, and for a saved result Linear's own ids and whether
 * a GitHub pull request is linked. Nothing else: never a message, a title, a link or any other text
 * from the answer.
 *
 * @module services/connectors/access/team-writes/sync-answers
 */

/** What one answer says. */
export type SyncAnswer =
  | {
      readonly state: 'not-synced';
      /** How Linear said "none": an empty list, `null`, or some of each. */
      readonly list: 'empty' | 'null' | 'mixed';
    }
  | {
      readonly state: 'synced';
      /** The service it is synced with, e.g. `github`; `unknown` when it had no usable name. */
      readonly service: string;
    }
  | {
      readonly state: 'cant-tell';
      /** Why, as a code. */
      readonly code: string;
    };

/** What the answer was asked for. */
export interface SyncQuestion {
  /** What `id` names. */
  readonly kind: 'issue' | 'comment' | 'team';
  /** The id the query was sent with: a tracker id, or an issue's short name or a team's key. */
  readonly id: string;
}

/** One thing a result is saved for: an issue, or a team's newest issues together. */
export interface SyncSubject extends SyncQuestion {
  readonly kind: 'issue' | 'team';
}

/** What one answer says about an issue or a team, with what is saved beside it. */
export interface SyncResult {
  readonly answer: SyncAnswer;
  /** Linear's own id for the issue or the team, or `undefined` when none came back. */
  readonly id: string | undefined;
  /** Linear's own id for the issue's team, or `undefined` when not known, and for a team. */
  readonly teamId: string | undefined;
  /** Whether the answer showed a GitHub pull request linked to the issue; never true for a team. */
  readonly pullRequestLinked: boolean;
}

type Fields = Readonly<Record<string, unknown>>;

/** How many `data` wrappers an answer may have around it: the provider's own, and GraphQL's. */
const MAX_WRAPPERS = 4;

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SERVICE = /^[a-z][a-z0-9_-]{0,31}$/;
const LINEAR_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PULL_REQUEST_PATH = /^\/[^/]+\/[^/]+\/pull\/\d+$/;

/**
 * An error's code as a record or a log may hold it, or the fallback for anything that isn't one.
 *
 * @param value - The code, from an app's or a provider's answer. Untrusted.
 * @param fallback - The code to use instead.
 */
export function safeCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && CODE.test(value) ? value : fallback;
}

/**
 * Linear's own id for a thing, lower-case so one thing never has two, or `undefined` for anything
 * else: a short name, a team's key or other text.
 *
 * @param value - The id, from a call or an answer. Untrusted.
 */
export function linearIdOf(value: unknown): string | undefined {
  const id = typeof value === 'string' ? value.toLowerCase() : '';
  return LINEAR_ID.test(id) ? id : undefined;
}

const cantTell = (code: string): SyncAnswer => ({ state: 'cant-tell', code });

function fieldsOf(value: unknown): Fields | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

/** A service's name, when it reads like one. */
function serviceName(value: unknown): string {
  const name = typeof value === 'string' ? value.toLowerCase() : '';
  return SERVICE.test(name) ? name : 'unknown';
}

/** The code of the error a wrapper carries, or `undefined` when it carries none. */
function errorIn(wrapper: Fields): string | undefined {
  const { errors, error, successful } = wrapper;
  const none = (value: unknown) => value === undefined || value === null || value === '';
  if (!none(errors) && !(Array.isArray(errors) && errors.length === 0)) {
    const first = Array.isArray(errors) ? fieldsOf(errors[0]) : undefined;
    return safeCode(fieldsOf(first?.extensions)?.code, 'GRAPHQL_ERROR');
  }
  return !none(error) || successful === false ? 'GRAPHQL_ERROR' : undefined;
}

/** The named root field, out of the wrappers around it; a code when it can't be read safely. */
function rootOf(answer: unknown, name: string): Fields | string {
  const roots: unknown[] = [];
  let wrapper = fieldsOf(answer);
  for (let depth = 0; wrapper; depth += 1) {
    if (depth > MAX_WRAPPERS) return 'UNREADABLE_ANSWER';
    const error = errorIn(wrapper);
    if (error) return error;
    if (Object.hasOwn(wrapper, name)) roots.push(wrapper[name]);
    wrapper = fieldsOf(wrapper.data);
  }
  // Two answers to one question say nothing about which is the real one.
  if (roots.length > 1) return 'UNREADABLE_ANSWER';
  return fieldsOf(roots[0]) ?? 'NOT_FOUND';
}

/** What one thing's `syncedWith` says. */
function listAnswer(thing: Fields): SyncAnswer {
  if (!Object.hasOwn(thing, 'syncedWith')) return cantTell('MISSING_FIELD');
  const list = thing.syncedWith;
  if (list === null) return { state: 'not-synced', list: 'null' };
  if (!Array.isArray(list)) return cantTell('UNREADABLE_FIELD');
  if (list.length === 0) return { state: 'not-synced', list: 'empty' };
  return { state: 'synced', service: serviceName(fieldsOf(list[0])?.service) };
}

/** What a comment's outside thread says; `undefined` when it has none, which adds nothing. */
function threadAnswer(comment: Fields): SyncAnswer | undefined {
  if (!Object.hasOwn(comment, 'externalThread') || comment.externalThread === undefined) {
    return cantTell('MISSING_FIELD');
  }
  const thread = comment.externalThread;
  if (thread === null) return undefined;
  return { state: 'synced', service: serviceName(fieldsOf(thread)?.subType) };
}

/** What a team's newest issues say, all of them together. */
function teamAnswer(team: Fields): SyncAnswer {
  if (!Object.hasOwn(team, 'issues')) return cantTell('MISSING_FIELD');
  const nodes = fieldsOf(team.issues)?.nodes;
  if (!Array.isArray(nodes)) return cantTell('UNREADABLE_FIELD');
  if (nodes.length === 0) return { state: 'not-synced', list: 'empty' };
  return strictestSyncAnswer(
    nodes.map((node) => {
      const issue = fieldsOf(node);
      return hasId(issue) ? listAnswer(issue) : cantTell('NOT_FOUND');
    })
  );
}

/** Whether a thing from the answer carries an id of its own. */
function hasId(thing: Fields | undefined): thing is Fields {
  return typeof thing?.id === 'string' && thing.id !== '';
}

/** Whether a name from the answer is the one asked for. Linear's ids and names ignore case. */
function names(value: unknown, asked: string): boolean {
  return typeof value === 'string' && value !== '' && value.toLowerCase() === asked.toLowerCase();
}

/**
 * Several answers as one: any synced one wins, then any that can't tell, and only all of them
 * reading "not synced" is not synced.
 *
 * @param answers - The answers, at least one.
 */
export function strictestSyncAnswer(answers: readonly SyncAnswer[]): SyncAnswer {
  const strict =
    answers.find((answer) => answer.state === 'synced') ??
    answers.find((answer) => answer.state === 'cant-tell');
  if (strict) return strict;
  const lists = new Set(answers.map((answer) => answer.state === 'not-synced' && answer.list));
  const [only] = lists;
  if (!only) return cantTell('NOT_FOUND');
  return { state: 'not-synced', list: lists.size === 1 ? only : 'mixed' };
}

/** The thing an answer is about, when it is the one asked for; a code when it isn't. */
function askedThing(answer: unknown, asked: SyncQuestion): Fields | string {
  const thing = rootOf(answer, asked.kind);
  if (typeof thing === 'string') return thing;
  if (!hasId(thing)) return 'NOT_FOUND';
  // An issue's short name and a team's key name it too; a comment has only its id.
  const name = { issue: thing.identifier, team: thing.key, comment: undefined }[asked.kind];
  return names(thing.id, asked.id) || names(name, asked.id) ? thing : 'WRONG_ID';
}

/**
 * What one Linear answer says about where an issue or a comment is synced, or any of a team's newest
 * issues. A comment is only as unsynced as the issue it is on, so its answer covers both.
 *
 * @param answer - The provider's answer, wrappers included. Untrusted.
 * @param asked - What the query asked for; an answer about anything else can't tell.
 */
export function syncAnswerOf(answer: unknown, asked: SyncQuestion): SyncAnswer {
  const thing = askedThing(answer, asked);
  if (typeof thing === 'string') return cantTell(thing);
  if (asked.kind === 'issue') return listAnswer(thing);
  if (asked.kind === 'team') return teamAnswer(thing);
  const issue = fieldsOf(thing.issue);
  const thread = threadAnswer(thing);
  return strictestSyncAnswer([
    listAnswer(thing),
    ...(thread ? [thread] : []),
    hasId(issue) ? listAnswer(issue) : cantTell('NOT_FOUND'),
  ]);
}

/** Whether one attachment is a link to a GitHub pull request. Its url is read here and dropped. */
function isPullRequest(attachment: unknown): boolean {
  const link = fieldsOf(attachment);
  if (link?.sourceType !== 'github' || typeof link.url !== 'string') return false;
  if (!URL.canParse(link.url)) return false;
  const { host, pathname } = new URL(link.url);
  return host === 'github.com' && PULL_REQUEST_PATH.test(pathname);
}

/** Whether an issue has a GitHub pull request linked; a code when its attachments can't be read. */
function pullRequestIn(issue: Fields): boolean | string {
  if (!Object.hasOwn(issue, 'attachments')) return 'MISSING_FIELD';
  const nodes = fieldsOf(issue.attachments)?.nodes;
  return Array.isArray(nodes) ? nodes.some(isPullRequest) : 'UNREADABLE_FIELD';
}

/**
 * A result that can't tell and knows nothing else.
 *
 * @param code - Why, as a code.
 */
export function unknownSyncResult(code: string): SyncResult {
  return { answer: cantTell(code), id: undefined, teamId: undefined, pullRequestLinked: false };
}

/**
 * What one Linear answer says about an issue or a team's newest issues, with what is saved beside
 * it. It is "not synced" only when Linear's own id and, for an issue, its attachments and its team
 * could be read as well.
 *
 * @param answer - The provider's answer, wrappers included. Untrusted.
 * @param asked - What the query asked for; an answer about anything else can't tell.
 */
export function syncResultOf(answer: unknown, asked: SyncSubject): SyncResult {
  const thing = askedThing(answer, asked);
  if (typeof thing === 'string') return unknownSyncResult(thing);
  const id = linearIdOf(thing.id);
  const linked = asked.kind === 'issue' && pullRequestIn(thing);
  const teamId = asked.kind === 'issue' ? linearIdOf(fieldsOf(thing.team)?.id) : undefined;
  return {
    answer: strictestSyncAnswer([
      asked.kind === 'issue' ? listAnswer(thing) : teamAnswer(thing),
      ...(typeof linked === 'string' ? [cantTell(linked)] : []),
      ...(id && (teamId || asked.kind === 'team') ? [] : [cantTell('UNREADABLE_ID')]),
    ]),
    id,
    teamId,
    pullRequestLinked: linked === true,
  };
}
