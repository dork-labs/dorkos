/**
 * What a person is told before a lasting change to what agents read without asking (spec
 * `fewer-asks` §8.4): trusting a source, or setting one agent's Outside text to Don't ask. The
 * server fills these in for the "Confirm it's you" sheet, and the app for its own dialog when there
 * is no owner account, so both say the same thing.
 *
 * Every name here comes from the server's own records, never from the request being confirmed.
 *
 * @module shared/permissions/ask-less-words
 */

/** Who else can write in a narrowed place. */
export const SCOPE_OTHER_WRITERS = {
  linear: 'Guests and apps that file issues, like support tools, can write in a team too.',
  github: 'Outside collaborators can push to a repo too.',
  slack: 'Guests and people from other companies (Slack Connect) can post in a channel too.',
} as const;

/** What a narrowed repo covers. */
export const REPO_SCOPE_COVERS =
  'Only code, commits and branches count. Issues, pull requests and comments still ask first.';

/** A connected account can take text from outside the team. */
export const OUTSIDE_WRITERS_CONNECTION =
  'Shared teams and channels in an app may include people outside your team.';

/** A host or a code host's repos can take text from outside the team. */
export const OUTSIDE_WRITERS_HOST = 'Public repos and pages accept text from anyone.';

/** An MCP server can hand back text from anyone. */
export const OUTSIDE_WRITERS_MCP = 'An MCP server can return text other people wrote.';

/** The button that trusts a source. */
export const TRUST_SOURCE_ACTION = 'Trust source';

/** The button that sets one agent's Outside text to Don't ask. */
export const OUTSIDE_TEXT_OFF_ACTION = 'Don’t ask about outside text';

/** One change, as a person confirms it. */
export interface AskLessConfirmWords {
  /** The question: a dialog's title, or the sheet's sentence. */
  question: string;
  /** What it does, in order. The warning is not among them. */
  lines: string[];
  /** The line to look at twice; it goes last. */
  warning?: string;
  /** The button that makes the change. */
  action: string;
}

/** One place inside an account, with its name when the server knows it. */
export interface TrustedPlaceNames {
  kind: 'team' | 'repo' | 'channel';
  value: string;
  name?: string | undefined;
}

/** A source to trust, as the server names it. */
export type TrustSubject =
  | {
      kind: 'connection';
      /** The app's name, like "Linear". */
      app: string;
      /** Which account it is, as the person knows it. */
      account: string;
      /** Absent for the whole account. */
      place?: TrustedPlaceNames | undefined;
    }
  | { kind: 'host'; name: string }
  | { kind: 'mcp-server'; name: string; endpoint?: string | undefined }
  | { kind: 'local-path'; path: string }
  /** The server has no record of what was named. */
  | { kind: 'unknown' };

/** Who else can write in each kind of place. */
const PLACE_WRITERS = {
  team: SCOPE_OTHER_WRITERS.linear,
  repo: SCOPE_OTHER_WRITERS.github,
  channel: SCOPE_OTHER_WRITERS.slack,
} as const;

/** One place in words: "the Engineering team", "acme/app", "#support". */
function placeWords({ kind, value, name }: TrustedPlaceNames): string {
  switch (kind) {
    case 'team':
      return name === undefined ? `team ${value}` : `the ${name} team`;
    case 'repo':
      return value;
    case 'channel':
      return name === undefined ? `channel ${value}` : `#${name}`;
  }
}

/** What to trust, in words, with no verb: "the Engineering team in Linear". */
export function trustSubjectWords(subject: TrustSubject): string {
  switch (subject.kind) {
    case 'connection':
      return subject.place
        ? `${placeWords(subject.place)} in ${subject.app}`
        : `everything in this ${subject.app} account`;
    case 'host':
      return subject.name;
    case 'mcp-server':
      return `the ${subject.name} MCP server`;
    case 'local-path':
      return 'this folder';
    case 'unknown':
      return 'a source DorkOS can’t name';
  }
}

/** Who else can write in a source, or nothing to say. */
export function trustSubjectWarning(subject: TrustSubject): string | undefined {
  switch (subject.kind) {
    case 'connection':
      return subject.place ? PLACE_WRITERS[subject.place.kind] : OUTSIDE_WRITERS_CONNECTION;
    case 'host':
      return OUTSIDE_WRITERS_HOST;
    case 'mcp-server':
      return OUTSIDE_WRITERS_MCP;
    default:
      return undefined;
  }
}

/** The line that names which one it is, when the question doesn't. */
function whichOne(subject: TrustSubject): string[] {
  switch (subject.kind) {
    case 'connection':
      return [`Account: ${subject.account}`];
    case 'mcp-server':
      return subject.endpoint === undefined ? [] : [subject.endpoint];
    case 'local-path':
      return [subject.path];
    default:
      return [];
  }
}

/**
 * What a person confirms before a source is trusted.
 *
 * @param subject - The source, named by the server.
 */
export function trustConfirmWords(subject: TrustSubject): AskLessConfirmWords {
  const repo = subject.kind === 'connection' && subject.place?.kind === 'repo';
  const warning = trustSubjectWarning(subject);
  return {
    question: `Trust ${trustSubjectWords(subject)}?`,
    lines: [
      ...whichOne(subject),
      `From now on, every agent you made can read ${repo ? 'its code' : 'it'} without asking first.`,
      ...(repo ? [REPO_SCOPE_COVERS] : []),
    ],
    ...(warning === undefined ? {} : { warning }),
    action: TRUST_SOURCE_ACTION,
  };
}

/**
 * What a person confirms before one agent's Outside text is set to Don't ask.
 *
 * @param agent - The agent's name, from the server.
 */
export function outsideTextOffWords(agent: string): AskLessConfirmWords {
  return {
    question: `Don’t ask when ${agent} reads outside text?`,
    lines: [
      `From now on, ${agent} won’t ask just because it read outside text.`,
      'Some things still ask: setup, other agents’ settings, spending and sends to people outside.',
    ],
    warning: `Text other people wrote could try to steer ${agent}.`,
    action: OUTSIDE_TEXT_OFF_ACTION,
  };
}
