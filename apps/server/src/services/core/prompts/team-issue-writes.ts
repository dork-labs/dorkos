/**
 * The rule behind an issue or comment write into the team's own tracker that needs no card. The
 * facts come from the server's own records, never from what a model or a caller says, and a fact
 * the server could not read asks.
 *
 * A write goes ahead with no card only when all of these hold:
 *
 * 1. it is `connectors.execute_write`, stored as class `write`, on an operation in
 *    {@link TEAM_ISSUE_WRITES} by exact name;
 * 2. the owner confirmed the app copies nothing outside the team;
 * 3. every argument is on that operation's list, the owner made the agent, and a person can answer
 *    a card in this turn;
 * 4. somebody on the team started the chain. A stranger's chain asks every time. One the server
 *    can't place asks once per turn;
 * 5. the app says that nothing in the operation's `checked` list is synced elsewhere: the issue or
 *    comment it changes, and the team a new or moved issue goes to, by that team's newest issues;
 * 6. the sources the chat ever read were saved beside the write first.
 *
 * What the turn read does not matter here, by design: the write stays inside the team's workspace.
 * Nor does the owner's trusted list: from the first record on, no read of the app counts as trusted
 * (`turn-power/mark-record/trusted-sources.ts`), and the record is saved before the write is sent.
 *
 * @module services/core/prompts/team-issue-writes
 */
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';

/** One thing a write is checked against: the app must say it is not synced elsewhere. */
export interface TeamIssueWriteCheck {
  /** What it is. A team is checked by its newest issues. */
  readonly kind: 'issue' | 'comment' | 'team';
  /** The argument that names it. */
  readonly argument: string;
  /** Checked only when the call carries the argument at all; otherwise always. */
  readonly onlyWhenSent?: true;
}

/** What one covered operation is, and the arguments its Activity line may name. */
interface TeamIssueWrite {
  /** What it changes. */
  readonly changes: 'issue' | 'comment';
  /** What the Activity line says it did. */
  readonly verb: 'created' | 'changed' | 'added';
  /** The argument that names what is changed; none for a write that makes a new issue. */
  readonly target?: string;
  /** Everything that must not be synced elsewhere. Never empty. */
  readonly checked: readonly [TeamIssueWriteCheck, ...TeamIssueWriteCheck[]];
  /** Every other argument it may carry. One that is on neither asks. */
  readonly fields: readonly string[];
}

/**
 * Every covered write, by app and exact operation name. Adding one is a security decision.
 *
 * @internal Exported for testing.
 */
export const TEAM_ISSUE_WRITES: Readonly<Record<string, Readonly<Record<string, TeamIssueWrite>>>> =
  {
    linear: {
      LINEAR_CREATE_LINEAR_ISSUE: {
        changes: 'issue',
        verb: 'created',
        checked: [{ kind: 'team', argument: 'team_id' }],
        fields: [
          'assignee_id',
          'cycle_id',
          'description',
          'due_date',
          'estimate',
          'label_ids',
          'parent_id',
          'priority',
          'project_id',
          'state_id',
          'team_id',
          'title',
        ],
      },
      LINEAR_UPDATE_ISSUE: {
        changes: 'issue',
        verb: 'changed',
        target: 'issueId',
        checked: [
          { kind: 'issue', argument: 'issueId' },
          // Naming a team moves the issue there.
          { kind: 'team', argument: 'teamId', onlyWhenSent: true },
        ],
        fields: [
          'assigneeId',
          'cycleId',
          'description',
          'dueDate',
          'estimate',
          'labelIds',
          'parentId',
          'priority',
          'projectId',
          'stateId',
          'teamId',
          'title',
        ],
      },
      LINEAR_CREATE_LINEAR_COMMENT: {
        changes: 'comment',
        verb: 'added',
        target: 'issueId',
        checked: [{ kind: 'issue', argument: 'issueId' }],
        fields: ['body'],
      },
      LINEAR_UPDATE_LINEAR_COMMENT: {
        changes: 'comment',
        verb: 'changed',
        target: 'comment_id',
        checked: [{ kind: 'comment', argument: 'comment_id' }],
        fields: ['body'],
      },
    },
  };

/**
 * Whether any write in an app is covered, so its switch is worth offering.
 *
 * @param toolkit - The app, from the connection's own row.
 */
export function teamIssueWritesSupported(toolkit: string): boolean {
  return Object.hasOwn(TEAM_ISSUE_WRITES, toolkit.toLowerCase());
}

/**
 * The argument a covered write names the existing issue or comment by, or `undefined` for a write
 * that makes a new issue or isn't covered.
 *
 * @param toolkit - The app, from the stored revision.
 * @param slug - The operation's exact name, from the stored revision.
 */
export function teamIssueWriteTarget(toolkit: string, slug: string): string | undefined {
  return coveredWrite(toolkit, slug)?.target;
}

/**
 * Everything one call must be checked against before it goes without a card; empty only for an
 * operation this rule doesn't cover.
 *
 * @param toolkit - The app, from the stored revision.
 * @param slug - The operation's exact name, from the stored revision.
 * @param argumentNames - The names of the call's arguments, whatever their values.
 */
export function teamIssueWriteChecks(
  toolkit: string,
  slug: string,
  argumentNames: readonly string[]
): readonly TeamIssueWriteCheck[] {
  const checked: readonly TeamIssueWriteCheck[] = coveredWrite(toolkit, slug)?.checked ?? [];
  return checked.filter((one) => !one.onlyWhenSent || argumentNames.includes(one.argument));
}

/**
 * What a covered write changes, or `undefined` for an operation this rule doesn't cover.
 *
 * @param toolkit - The app, from the stored revision.
 * @param slug - The operation's exact name, from the stored revision.
 */
export function teamIssueWriteChanges(
  toolkit: string,
  slug: string
): 'issue' | 'comment' | undefined {
  return coveredWrite(toolkit, slug)?.changes;
}

/** What one write is decided on. */
export interface TeamIssueWriteFacts {
  /** The action, by id. */
  readonly actionId: string;
  /** The app, from the stored revision. */
  readonly toolkit: string;
  /** The operation's exact name, from the stored revision. */
  readonly slug: string;
  /** The stored class of the revision. */
  readonly classification: 'read' | 'write' | 'destructive';
  /** The names of the call's arguments, never their values. */
  readonly argumentNames: readonly string[];
  /** Whether the owner made the agent; `undefined` when it could not be told. */
  readonly ownerMade: boolean | undefined;
  /** Whether a person can answer a card in this turn; `undefined` when it could not be told. */
  readonly personCanAnswer: boolean | undefined;
  /** Whether the owner confirmed the app copies nothing outside the team. */
  readonly ownerConfirmed: boolean | undefined;
  /** Who started the chain the turn belongs to. */
  readonly chainOrigin: ChainOrigin;
  /** Whether a person already said yes to one of these writes on this connection this turn. */
  readonly approvedThisTurn: boolean;
  /**
   * Whether anything the write is checked against is synced elsewhere; `undefined` when any of it
   * could not be told.
   */
  readonly synced: boolean | undefined;
  /** Whether the chat's sources were saved beside this write. */
  readonly sourcesSaved: boolean;
}

/** Why the rule answered as it did; never shown to a person. */
export type TeamIssueWriteWhy =
  | 'not-covered'
  | 'unlisted-argument'
  | 'not-owner-made'
  | 'nobody-to-ask'
  | 'not-confirmed'
  | 'stranger-chain'
  | 'unplaced-chain'
  | 'synced'
  | 'sync-unknown'
  | 'sources-not-saved'
  | 'allowed';

function coveredWrite(toolkit: string, slug: string): TeamIssueWrite | undefined {
  const app = toolkit.toLowerCase();
  if (!Object.hasOwn(TEAM_ISSUE_WRITES, app)) return undefined;
  const writes = TEAM_ISSUE_WRITES[app]!;
  return Object.hasOwn(writes, slug) ? writes[slug] : undefined;
}

/**
 * Why a write needs no card, or the first thing that keeps it asking.
 *
 * @param facts - What the server verified about the call.
 */
export function teamIssueWriteWhy(facts: TeamIssueWriteFacts): TeamIssueWriteWhy {
  const write = coveredWrite(facts.toolkit, facts.slug);
  if (!write || facts.actionId !== 'connectors.execute_write' || facts.classification !== 'write') {
    return 'not-covered';
  }
  const listed = new Set([...(write.target ? [write.target] : []), ...write.fields]);
  if (facts.ownerConfirmed !== true) return 'not-confirmed';
  if (!facts.argumentNames.every((name) => listed.has(name))) return 'unlisted-argument';
  if (facts.ownerMade !== true) return 'not-owner-made';
  if (facts.personCanAnswer !== true) return 'nobody-to-ask';
  if (facts.chainOrigin === 'stranger') return 'stranger-chain';
  if (facts.chainOrigin !== 'team' && !facts.approvedThisTurn) return 'unplaced-chain';
  if (facts.synced !== false) return facts.synced ? 'synced' : 'sync-unknown';
  return facts.sourcesSaved ? 'allowed' : 'sources-not-saved';
}

/** One finished write, for its Activity line. */
export interface TeamIssueWriteRecord {
  /** The agent's name. */
  readonly agentName: string;
  /** The app, from the stored revision. */
  readonly toolkit: string;
  /** The operation's exact name. */
  readonly slug: string;
  /** The issue, as the app's answer or the server's own read named it. */
  readonly issue: string | undefined;
  /** The names of the call's arguments. */
  readonly argumentNames: readonly string[];
  /** One key per source the chat ever read; `undefined` when the set was not recorded. */
  readonly sources: readonly string[] | undefined;
  /** How the call ended; `cancelled` when it was stopped, `unknown` when no answer came back. */
  readonly outcome: 'success' | 'failed' | 'cancelled' | 'unknown';
}

/** What the Activity line says, and the details kept beside it. */
export interface TeamIssueWriteLine {
  /** The one sentence a person reads. */
  readonly summary: string;
  /** The details, names only: never an argument's value. */
  readonly metadata: {
    readonly operation: string;
    readonly issue?: string;
    readonly fields: readonly string[];
    readonly sources: readonly string[];
    readonly outcome: TeamIssueWriteRecord['outcome'];
  };
}

/** A tracker's short issue name (`ENG-12`): anything else is left out of the line. */
const ISSUE_NAME = /^[A-Z][A-Z0-9]{0,9}-\d{1,9}$/;

/** A tracker's own id for an issue or a comment. */
const TRACKER_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * An issue or comment name as a record may hold it: a short issue name or a tracker id, and
 * `undefined` for anything else, so no other text is ever kept.
 *
 * @param value - The value, from a call or an app's answer. Untrusted.
 */
export function trackerNameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return ISSUE_NAME.test(value) || TRACKER_ID.test(value) ? value : undefined;
}

/**
 * The one Activity line for a write that showed no card, or `undefined` for an operation this rule
 * doesn't cover. Built after the app answered, so it says what happened.
 *
 * @param record - The finished write.
 */
export function teamIssueWriteLine(record: TeamIssueWriteRecord): TeamIssueWriteLine | undefined {
  const write = coveredWrite(record.toolkit, record.slug);
  if (!write) return undefined;
  const fields = write.fields.filter((name) => record.argumentNames.includes(name));
  const issue = record.issue && ISSUE_NAME.test(record.issue) ? record.issue : undefined;
  const what =
    write.changes === 'comment'
      ? `a comment on ${issue ?? 'an issue'}`
      : (issue ?? (write.target ? 'an issue' : 'a new issue'));
  const did = {
    success: `${write.verb} ${what} without asking`,
    failed: `tried to write ${what} without asking, and it failed`,
    // A stop can land after the app already took the write, so this can't say nothing changed.
    cancelled: `may have ${write.verb} ${what} without asking: the change was stopped partway`,
    unknown: `may have ${write.verb} ${what} without asking: no answer came back`,
  }[record.outcome];
  return {
    summary: `${record.agentName} ${did}`,
    metadata: {
      operation: record.slug,
      ...(issue ? { issue } : {}),
      fields,
      sources: record.sources ?? ['unknown'],
      outcome: record.outcome,
    },
  };
}
