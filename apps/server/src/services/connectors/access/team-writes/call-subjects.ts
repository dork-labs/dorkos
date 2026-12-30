/**
 * What one finished tracker call was about, by name only: the issue its record names, and the issues
 * and teams a quiet check (`quiet-checks.ts`) asks Linear about. Every id here comes from a call's
 * arguments or an app's answer, so only a value shaped like an id or a short name is ever kept.
 *
 * @module services/connectors/access/team-writes/call-subjects
 */
import { teamIssueWriteChecks, trackerNameOf } from './write-rules.js';
import { linearIdOf, type SyncSubject } from './sync-answers.js';

/** The one app the checks can ask. */
const LINEAR = 'linear';

/** The single-issue read, by exact name, and the argument that names its issue. */
const READ_ISSUE = 'LINEAR_GET_LINEAR_ISSUE';
const READ_ISSUE_ARGUMENT = 'issue_id';

/** A team's key (`ENG`): what an issue's short name starts with. */
const TEAM_KEY = /^[A-Z][A-Z0-9]{0,9}$/;

/** One finished call. */
export interface FinishedCall {
  /** The app, from the stored revision. */
  readonly toolkit: string;
  /** The operation's exact name, from the stored revision. */
  readonly slug: string;
  /** The call's arguments. Untrusted. */
  readonly arguments: Readonly<Record<string, unknown>>;
  /** The app's answer. Untrusted. */
  readonly data: unknown;
}

/** What one finished call was about. */
export interface CallSubjects {
  /** Whether it changed something, rather than only reading an issue. */
  readonly write: boolean;
  /** The issues and teams it names, each by an id {@link savedIdOf} accepts. */
  readonly subjects: readonly SyncSubject[];
  /** Whether it was about an issue or a team that nothing usable names. */
  readonly unnamed: boolean;
}

/** A plain object's field, or `undefined`. */
function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** The issue in an app's answer, whether or not the answer wraps it. */
const issueIn = (data: unknown): unknown => field(data, 'issue') ?? data;

/**
 * The issue an app's answer names, by its short name or its id.
 *
 * @param data - The app's answer. Untrusted.
 */
export function issueNamedIn(data: unknown): string | undefined {
  const issue = issueIn(data);
  return trackerNameOf(field(issue, 'identifier')) ?? trackerNameOf(field(issue, 'id'));
}

/**
 * The id a saved result goes under: Linear's own id in lower case or, until that is known, an
 * issue's short name or a team's key in upper case. `undefined` for any other text.
 *
 * @param kind - Whether it names an issue or a team.
 * @param value - The id, from a call or an answer. Untrusted.
 */
export function savedIdOf(kind: SyncSubject['kind'], value: unknown): string | undefined {
  const own = linearIdOf(value);
  if (own || typeof value !== 'string') return own;
  const name = value.toUpperCase();
  if (kind === 'issue') return trackerNameOf(name);
  return TEAM_KEY.test(name) ? name : undefined;
}

/** What a covered write names, before any of it is known to be usable. */
function namedByWrite(call: FinishedCall): { kind: SyncSubject['kind']; value: unknown }[] {
  const { toolkit, slug, data } = call;
  const checks = teamIssueWriteChecks(toolkit, slug, Object.keys(call.arguments));
  if (checks.length === 0) return [];
  const teams = checks.filter((check) => check.kind === 'team');
  const changed = checks.find((check) => check.kind !== 'team');
  const answered = linearIdOf(field(issueIn(data), 'id'));
  let issue: unknown = answered; // A new issue: only the answer names it.
  if (changed?.kind === 'comment') {
    const its = field(field(data, 'comment') ?? data, 'issue');
    issue = savedIdOf('issue', field(its, 'id')) ?? field(its, 'identifier');
  } else if (changed) {
    const sent = call.arguments[changed.argument];
    // A move gives the issue a new short name, so the one sent no longer finds it.
    issue = teams.length > 0 && !linearIdOf(sent) ? (answered ?? sent) : sent;
  }
  return [
    { kind: 'issue', value: issue },
    ...teams.map(({ argument }) => ({ kind: 'team' as const, value: call.arguments[argument] })),
  ];
}

/**
 * What one finished call was about, or `undefined` for a call no quiet check follows: anything but a
 * read of one issue or a write the owner's team-writes rule covers.
 *
 * @param call - The finished call.
 */
export function subjectsOfCall(call: FinishedCall): CallSubjects | undefined {
  if (call.toolkit.toLowerCase() !== LINEAR) return undefined;
  const read = call.slug === READ_ISSUE;
  const named = read
    ? [{ kind: 'issue' as const, value: call.arguments[READ_ISSUE_ARGUMENT] }]
    : namedByWrite(call);
  if (named.length === 0) return undefined;
  const subjects = named.flatMap(({ kind, value }) => {
    const id = savedIdOf(kind, value);
    return id ? [{ kind, id }] : [];
  });
  return { write: !read, subjects, unnamed: subjects.length < named.length };
}
