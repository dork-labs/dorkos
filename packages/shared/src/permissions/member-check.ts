/**
 * The member check: may this member take this action in this space (spec
 * `member-checks` §4, invariant M1).
 *
 * Pure. It reads a member, an action and the space a call acts in, and nothing
 * else: no place, no session, no turn, no store (M4, M6). The registry asks it
 * once before a capability runs; a handler never compares a level itself.
 *
 * Two rows are decided here: a person at Owner and an agent of an Owner may take
 * every action. The Admin, Member and Guest rows are placeholders that refuse
 * every action until equal accounts decide them (ADR `261006-235239`). No path
 * on a Mac reaches them.
 *
 * @module shared/permissions/member-check
 */
import type { CapabilityTier } from '../capabilities.js';
import type { PermissionAreaId } from './permission-schemas.js';

/**
 * A member's access level in one space. Four values so nothing changes shape later.
 * Only `'owner'` is reached by any path in spec `member-checks`. `'admin'`, `'member'`
 * and `'guest'` are placeholders for equal accounts (ADR `261006-235239`): no path on a
 * Mac reaches them, and no step or proof depends on what they allow.
 */
export type MemberLevel = 'owner' | 'admin' | 'member' | 'guest';

/** Every member level, highest first. The order {@link effectiveLevel} takes the lower of. */
export const MEMBER_LEVELS: readonly MemberLevel[] = Object.freeze([
  'owner',
  'admin',
  'member',
  'guest',
]);

/** Who is asking, as a member of one space. Never a place, a credential or a header. */
export type Member =
  | {
      /** A person. */
      kind: 'person';
      /** The person's level in this space. */
      level: MemberLevel;
      /** Present when a program acts as this person's member: the key's id and the most it may hold. */
      program?: { keyId: string; ceiling: MemberLevel };
    }
  | {
      /** An agent. */
      kind: 'agent';
      /** The agent's own level in this space. */
      level: MemberLevel;
      /** The level of the member who owns the agent, in the same space (M6). */
      ownerLevel: MemberLevel;
      /**
       * The agent's id, or `null` when it could not be found for a verified identity
       * (spec `member-checks` §6.3, as built). Membership is decided by the verified
       * identity, never by this id: nothing may decide by it until it says what `null`
       * answers. Item 16 needs it non-null (DOR-5316).
       */
      agentId: string | null;
    };

/** What the member wants to do: the capability's own id, its fixed tier, and the area this call touches. */
export interface MemberAction {
  /** The capability's id, as the registry knows it. */
  capabilityId: string;
  /** The capability's fixed tier. */
  tier: CapabilityTier;
  /** The permission area this call touches, or `null` for none. */
  area: PermissionAreaId | null;
}

/** The space a call acts in. Set by the registry from one builder; never read from a caller (M8). */
export interface SpaceInCall {
  /** A `dork:space:` reference (`packages/shared/src/dork-ref.ts`), when this server has a usable space id. Never read by the gate. */
  ref?: string;
  /** True for a person's private space: just them and their agents. */
  private: boolean;
}

/** Why the member check refused. */
export type MemberRefusalReason = 'not-a-member' | 'level-refuses';

/** The member check's answer. */
export type MemberVerdict =
  | {
      allowed: true;
      /** The effective level that allowed it, or `'outside'` for a non-member passed on in a private space. */
      level: MemberLevel | 'outside';
    }
  | {
      allowed: false;
      /** Why it refused. */
      reason: MemberRefusalReason;
      /** The effective level that was refused; absent for a non-member. */
      level?: MemberLevel;
      /** What lowered the level, when something did: the agent's owner, or the program's key. */
      boundedBy?: 'owner' | 'key';
    };

/** A member's effective level, and what lowered it when something did. */
interface EffectiveLevel {
  /** The level the rows are read at. */
  level: MemberLevel;
  /** The agent's owner or the program's key, when it held the level below the member's own. */
  boundedBy?: 'owner' | 'key';
}

/**
 * Whether a value is one of the four levels. Levels come from stored data (G4), so
 * the check never trusts the type: an unknown string, a different case, or a name
 * an object inherits (`constructor`, `__proto__`) is not a level.
 *
 * @param value - The value to test.
 */
export function isMemberLevel(value: unknown): value is MemberLevel {
  return typeof value === 'string' && (MEMBER_LEVELS as readonly string[]).includes(value);
}

/** Whether every level a member carries is one of the four, and its kind is known. */
function holdsOnlyKnownLevels(member: Member): boolean {
  if (typeof member !== 'object' || member === null || !isMemberLevel(member.level)) return false;
  if (member.kind === 'agent') return isMemberLevel(member.ownerLevel);
  if (member.kind !== 'person') return false;
  const { program } = member;
  if (program === undefined) return true;
  return typeof program === 'object' && program !== null && isMemberLevel(program.ceiling);
}

/**
 * Whether a level's row allows an action. One constant, so the shape does not change
 * when equal accounts give the placeholder rows their values.
 *
 * `owner` is decided: every area, every tier. `admin`, `member` and `guest` are
 * PLACEHOLDERS that refuse every action. They are reached by no path in spec
 * `member-checks`, no step depends on their values, and equal accounts decide them,
 * with people's and agents' own defaults and the switches that edit them
 * (ADR `261006-235239`).
 */
export const MEMBER_LEVEL_ROWS: Readonly<Record<MemberLevel, (action: MemberAction) => boolean>> =
  Object.freeze({
    owner: () => true,
    admin: () => false,
    member: () => false,
    guest: () => false,
  });

/** The lower of two levels. */
function lower(a: MemberLevel, b: MemberLevel): MemberLevel {
  return MEMBER_LEVELS.indexOf(a) >= MEMBER_LEVELS.indexOf(b) ? a : b;
}

/**
 * A member's effective level (spec §4.2): a person's own level, held down to the key's
 * ceiling when a program acts as them; an agent's own level, held down to its owner's
 * (M6, an agent is never above its owner). Only called once every level is known.
 *
 * @param member - Who is asking.
 */
function effectiveLevel(member: Member): EffectiveLevel {
  const bound =
    member.kind === 'agent'
      ? { level: member.ownerLevel, by: 'owner' as const }
      : member.program
        ? { level: member.program.ceiling, by: 'key' as const }
        : null;
  if (!bound) return { level: member.level };
  const level = lower(member.level, bound.level);
  return level === member.level ? { level } : { level, boundedBy: bound.by };
}

/**
 * May this member take this action in this space (spec §4.4).
 *
 * A non-member is refused, except in a private space, where the check refuses no
 * one: the caller passes on as `'outside'` to its door and to today's checks of who
 * is calling. A member is answered by its effective level's row. A member carrying
 * anything but the four levels (as its level, its owner's, or its key's ceiling) is
 * refused, never ranked: stored data is not trusted to match the type.
 *
 * @param member - The member, or `'not-a-member'` when the directory answers none.
 * @param action - The capability, its tier, and the area this call touches.
 * @param space - The space the call acts in; only `private` is read.
 */
export function mayMember(
  member: Member | 'not-a-member',
  action: MemberAction,
  space: SpaceInCall
): MemberVerdict {
  if (member === 'not-a-member') {
    return space.private
      ? { allowed: true, level: 'outside' }
      : { allowed: false, reason: 'not-a-member' };
  }
  if (!holdsOnlyKnownLevels(member)) return { allowed: false, reason: 'level-refuses' };
  const { level, boundedBy } = effectiveLevel(member);
  const row = Object.hasOwn(MEMBER_LEVEL_ROWS, level) ? MEMBER_LEVEL_ROWS[level] : undefined;
  if (row?.(action) === true) return { allowed: true, level };
  return { allowed: false, reason: 'level-refuses', level, ...(boundedBy ? { boundedBy } : {}) };
}
