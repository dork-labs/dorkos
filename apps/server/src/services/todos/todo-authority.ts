/**
 * The power a to-do carries (DOR-3088, Security's musts 1 and 3): who may have
 * shaped its words, read from the row's `authority` and `authority_marks` columns.
 *
 * Both columns are NOT NULL, and reading them fails closed: a value this module cannot read is
 * never taken as permission. An authority it does not recognise reads as `runtime-default` (the
 * stranger's bound), and marks it cannot read carry the outsider mark (`parseStoredMarks`).
 *
 * `legacy` is only ever READ. The migration wrote it on rows from before to-dos, and both a
 * trigger in the database and {@link writeAuthority} refuse it on every later write.
 *
 * @module services/todos/todo-authority
 */
import type {
  PermissionAsks,
  PermissionReach,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { stricterLevel } from '@dorkos/shared/permission-semantics';
import {
  hasMarks,
  mergeMarks,
  NO_MARKS,
  parseStoredMarks,
  type TurnMarks,
} from '../core/turn-power/turn-marks.js';

/** What a row's `authority` column says. */
export type TodoAuthority =
  /** A row from before to-dos: an agent's own promise, in its own words. Read only. */
  | { readonly kind: 'legacy' }
  /** An agent's own promise, made by that agent for itself. */
  | { readonly kind: 'self' }
  /** Made, and only ever changed, by the person who owns this DorkOS. */
  | { readonly kind: 'person' }
  /** An outsider touched it, or nobody could vouch for who did: the stranger's bound. */
  | { readonly kind: 'runtime-default' }
  /** The lowest level of every turn that made or changed it. Marks are kept apart. */
  | {
      readonly kind: 'level';
      readonly level: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'>;
    };

/** What a new write may carry: anything but `legacy`. */
export type WritableTodoAuthority = Exclude<TodoAuthority, { kind: 'legacy' }>;

/** The fail-closed reading of an authority nobody can read. */
export const UNREADABLE_AUTHORITY: TodoAuthority = Object.freeze({ kind: 'runtime-default' });

/** The fail-closed reading of marks nobody can read: the outsider mark, as `parseStoredMarks`. */
const UNREADABLE_MARKS: TurnMarks = Object.freeze({ outsider: true });

/** The outsider mark alone. */
const OUTSIDER: TurnMarks = Object.freeze({ outsider: true });

const ASKS: readonly PermissionAsks[] = ['always', 'when-risky', 'never'];
const REACH: readonly PermissionReach[] = ['read', 'edit', 'workspace', 'everything'];
const NAMED = new Set(['legacy', 'self', 'person', 'runtime-default']);

/**
 * Read a row's `authority` column. Anything unrecognised reads as `runtime-default`.
 *
 * @param stored - The column's value.
 */
export function readAuthority(stored: string | null | undefined): TodoAuthority {
  if (typeof stored !== 'string') return UNREADABLE_AUTHORITY;
  if (NAMED.has(stored)) return { kind: stored } as TodoAuthority;
  try {
    const value = JSON.parse(stored) as { asks?: unknown; reach?: unknown; auto?: unknown };
    if (
      typeof value !== 'object' ||
      value === null ||
      !ASKS.includes(value.asks as PermissionAsks) ||
      !REACH.includes(value.reach as PermissionReach)
    ) {
      return UNREADABLE_AUTHORITY;
    }
    return {
      kind: 'level',
      level: {
        asks: value.asks as PermissionAsks,
        reach: value.reach as PermissionReach,
        ...(value.auto === true ? { auto: true as const } : {}),
      },
    };
  } catch {
    return UNREADABLE_AUTHORITY;
  }
}

/**
 * The column value for an authority. `legacy` is refused: no new write may claim it.
 *
 * @param authority - What the row should carry.
 * @throws When asked to write `legacy`.
 */
export function writeAuthority(authority: WritableTodoAuthority): string {
  if ((authority as TodoAuthority).kind === 'legacy') {
    throw new Error('legacy authority is only for rows from before to-dos');
  }
  if (authority.kind !== 'level') return authority.kind;
  const { asks, reach, auto } = authority.level;
  return JSON.stringify({ asks, reach, ...(auto === true ? { auto: true } : {}) });
}

/**
 * Read a row's `authority_marks` column. Marks that cannot be read are the outsider mark.
 *
 * @param stored - The column's value.
 */
export function readAuthorityMarks(stored: string | null | undefined): TurnMarks {
  // NOT NULL in the table, so a missing value is a value nobody can vouch for.
  if (stored === null || stored === undefined || stored === '') return UNREADABLE_MARKS;
  return parseStoredMarks(stored);
}

/**
 * Whether a stored to-do's words came from outside the team (DOR-4666): its marks carry the
 * outsider mark, because a stranger made it or changed its words (`floorAfter` merges an edit's
 * marks in), or it was made from a stranger's post. An outsider's to-do counts whatever its marks
 * say, for rows written before marks were kept (Security's backstop). Marks nobody can read, and a
 * to-do that is gone, count as outside.
 *
 * @param row - The stored row, or undefined when there is none.
 */
export function rowCarriesOutsideWords(
  row: { readonly assignedByKind: string; readonly authorityMarks: string } | undefined
): boolean {
  if (row === undefined || row.assignedByKind === 'outsider') return true;
  return readAuthorityMarks(row.authorityMarks).outsider === true;
}

/**
 * The column value for a set of marks: `{}` when there are none.
 *
 * @param marks - The marks.
 */
export function writeAuthorityMarks(marks: TurnMarks): string {
  return hasMarks(marks) ? JSON.stringify(marks) : '{}';
}

/**
 * How much each kind of authority lets its words do, highest first. `self` and `legacy` are an
 * agent's own words at its own level; a recorded `level` is a ceiling below that; `runtime-default`
 * is the stranger's bound.
 */
const RANK: Record<TodoAuthority['kind'], number> = {
  person: 3,
  self: 2,
  legacy: 2,
  level: 1,
  'runtime-default': 0,
};

/**
 * The lower of two authorities (Security's Must 3): what a row carries once both actors have
 * touched it. Two recorded levels meet at the stricter of the two. Never returns `legacy` unless
 * both sides are `legacy`, so a change to an old row stops it being one.
 *
 * @param a - One authority.
 * @param b - The other.
 */
export function lowerAuthority(a: TodoAuthority, b: TodoAuthority): TodoAuthority {
  // `legacy` survives only a meeting of two legacy sides; anything else touching an old row makes
  // it a new write, which counts as the agent's own words (`self`) at most.
  if (a.kind === 'legacy' && b.kind === 'legacy') return a;
  const x: TodoAuthority = a.kind === 'legacy' ? { kind: 'self' } : a;
  const y: TodoAuthority = b.kind === 'legacy' ? { kind: 'self' } : b;
  if (x.kind === 'level' && y.kind === 'level') {
    const { asks, reach, auto } = stricterLevel(x.level, y.level);
    return { kind: 'level', level: { asks, reach, ...(auto === true ? { auto } : {}) } };
  }
  return RANK[x.kind] <= RANK[y.kind] ? x : y;
}

/**
 * The authority of an agent's own words, made in a turn at `level` (Security's Must 1): its own
 * standing (`self`), held to that turn's level when it ran under one.
 *
 * @param level - The turn's level, when known.
 */
export function ownWordsAuthority(
  level: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'> | undefined
): WritableTodoAuthority {
  const own: WritableTodoAuthority = { kind: 'self' };
  return level ? (lowerAuthority(own, { kind: 'level', level }) as WritableTodoAuthority) : own;
}

/**
 * The marks an agent's words carry (Security, #3454): its turn's own marks, plus the outsider mark
 * when that turn's level is unknown. A level DorkOS cannot read vouches for nothing, so the words
 * keep their standing but say so; a known, clean level adds nothing.
 *
 * @param level - The turn's level, when known.
 * @param marks - The turn's marks.
 */
export function agentWordsMarks(
  level: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'> | undefined,
  marks: TurnMarks
): TurnMarks {
  return level ? marks : mergeMarks(marks, OUTSIDER);
}

/** Who is acting on a to-do, as the server established it. Never read from a request body. */
export type TodoActor =
  /**
   * The person who owns this DorkOS, through the app. `proven` only for a request that carries the
   * owner's own session cookie and is not held by the network hold, or, with no owner account, the
   * person at this computer (`personProof`); anything less writes no `person` authority. `ownerless`
   * grants the no-owner allowance (`todo-policy`) to a request that does not prove the person: when
   * the install has no owner account, or, on `/api/todos` only, when it is the owner's own sign-in
   * on a network device not let run agents (DOR-5070). `held`
   * marks that sign-in: it may not give an agent work (`mayGiveAgentWork`).
   */
  | {
      readonly kind: 'person';
      readonly proven: boolean;
      readonly ownerless?: boolean;
      readonly held?: boolean;
    }
  /**
   * An agent, by the Mesh id `callerAgentId` resolved, with the level and marks of the turn it is
   * acting from. An unknown level (a restart, a caller with no recorded turn) is the stranger bound.
   */
  | {
      readonly kind: 'agent';
      readonly agentId: string;
      readonly level: Pick<TurnPermissionLevel, 'asks' | 'reach' | 'auto'> | undefined;
      readonly marks: TurnMarks;
      /** The chat it acts from, from the verified caller, when known. */
      readonly sessionId?: string;
    }
  /** Somebody outside the owner's circle: a guest in a shared space, a bridged chat's user. */
  | { readonly kind: 'outsider'; readonly id: string };

/**
 * The authority and marks an actor's own words carry. A guest, a bridged user, and a person who
 * did not prove it get the stranger bound and the outsider mark, on every runtime.
 *
 * @param actor - Who is acting.
 */
export function authorityOf(actor: TodoActor): {
  authority: WritableTodoAuthority;
  marks: TurnMarks;
} {
  switch (actor.kind) {
    case 'person':
      return actor.proven
        ? { authority: { kind: 'person' }, marks: NO_MARKS }
        : { authority: { kind: 'runtime-default' }, marks: OUTSIDER };
    case 'agent':
      return actor.level
        ? { authority: { kind: 'level', level: actor.level }, marks: actor.marks }
        : {
            authority: { kind: 'runtime-default' },
            marks: agentWordsMarks(undefined, actor.marks),
          };
    case 'outsider':
      return { authority: { kind: 'runtime-default' }, marks: OUTSIDER };
  }
}

/**
 * A row's authority and marks after an actor touches it: the lower authority, every mark of both.
 *
 * @param stored - The row's `authority` and `authority_marks` columns.
 * @param actor - Who is changing it.
 * @returns The two column values to write.
 */
export function floorAfter(
  stored: { authority: string; authorityMarks: string },
  actor: TodoActor
): { authority: string; authorityMarks: string } {
  const own = authorityOf(actor);
  const lowered = lowerAuthority(readAuthority(stored.authority), own.authority);
  return {
    // `lowerAuthority` returns legacy only when both sides are, and an actor's never is.
    authority: writeAuthority(lowered as WritableTodoAuthority),
    authorityMarks: writeAuthorityMarks(
      mergeMarks(readAuthorityMarks(stored.authorityMarks), own.marks)
    ),
  };
}

/**
 * Whose spend a turn an actor asked for counts against. Only a proven person is never charged; a
 * request that did not prove the person could be any program here, so it shares one capped charge.
 *
 * @param actor - Who asked.
 */
export function chargeOf(actor: TodoActor): string | null {
  if (actor.kind === 'agent') return actor.agentId;
  if (actor.kind === 'outsider') return `outsider:${actor.id}`;
  return actor.proven ? null : 'unproven-person';
}

/**
 * Whether a maker may name the folder a new to-do's turn works in: the proven person, or an agent
 * whose turn has a known level and no mark, and never for a to-do made from a marked message. Its
 * to-do then carries no mark and a known power, so a folder never reaches a turn on words DorkOS
 * can't vouch for (DOR-5704).
 *
 * @param actor - Who is making it.
 * @param sourceMarks - The marks of the message it is made from, if any.
 */
export function mayNameFolder(actor: TodoActor, sourceMarks: TurnMarks = NO_MARKS): boolean {
  if (hasMarks(sourceMarks)) return false;
  if (actor.kind === 'person') return actor.proven;
  return isVouchedAgent(actor);
}

/**
 * Whether an actor is an agent in a turn DorkOS can vouch for: its level is known and nothing
 * marks it.
 *
 * @param actor - Who is acting.
 */
export function isVouchedAgent(actor: TodoActor): boolean {
  return actor.kind === 'agent' && actor.level !== undefined && !hasMarks(actor.marks);
}

/**
 * Who acted, for the audit row.
 *
 * @param actor - Who acted.
 */
export function actorLabel(actor: TodoActor): string {
  if (actor.kind === 'agent') return `agent:${actor.agentId}`;
  if (actor.kind === 'outsider') return `outsider:${actor.id}`;
  return actor.proven ? 'person' : 'person:unproven';
}
