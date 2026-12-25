/**
 * The rules object: what one running turn may do natively, built by the space
 * side and read by the runtime that runs the turn (spec
 * `computer-side-starts-alone` §5.2, gate note
 * `specs/space-computer-contract/design-permission-gate.md` §3 and §6).
 *
 * On a Mac both sides share one process, so the object is unsigned and deeply
 * frozen, and a change is a new object handed through a callback. The payload
 * is the one the wire will carry once a remote computer signs and checks it,
 * so a Mac and a cloud computer cannot drift.
 *
 * Plain data only: every field is a JSON value, and the schema is strict, so a
 * callback slipped in beside the data is refused rather than dropped.
 *
 * It never holds a credential, a bearer, a connection's identity, another
 * agent's rules, or anything about people.
 *
 * @module shared/turn-rules
 */
import { z } from 'zod';
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from './agent-runtime.js';
import { clampModeToCeiling, type DeclaredModes } from './permission-semantics.js';
import { TeammateOriginSchema, TurnPermissionCeilingSchema } from './turn-port.js';

/** The fixed label every rules object carries; a signed copy is signed under it. */
export const TURN_RULES_LABEL = 'dorkos-agent-rules/v1';

/** A folder, as an absolute path. */
const FolderSchema = z.string().min(1).max(4096);

/** The marks a turn carries; marks only ever rise within one run. */
export const TurnRulesMarksSchema = z.strictObject({
  /** The turn read words from outside the owner's circle. */
  outsider: z.boolean(),
  /** The teammates whose words started the chain; empty means no teammate mark. */
  teammate: z.array(TeammateOriginSchema).readonly(),
});

/** The marks a turn carries. */
export type TurnRulesMarks = z.infer<typeof TurnRulesMarksSchema>;

/**
 * What the space keeps beside the outsider mark about outside words this turn
 * may hold, each read by a different computer-side check. Like the marks,
 * these only ever rise within one run.
 */
const TurnRulesOutsideTextSchema = z.strictObject({
  /** The outside-words note: a room turn answered them, or a chat handed them on. */
  note: z.boolean(),
  /** A read the "Outside text" switch let through, which setup folders still count. */
  letThrough: z.boolean(),
  /** The wider test the status reads use: a mark, the note, or a stranger's launch. */
  chatRead: z.boolean(),
});

/**
 * Which DorkOS tools the turn is shown, as the space computed it for this run. `built` says it did:
 * an object with no list hides every gated tool, so a list that failed is never read as "hide none".
 */
const TurnRulesToolsSchema = z.strictObject({
  /** Whether the space computed the list; everything below is empty when it did not. */
  built: z.boolean(),
  /** The tool names left out of the turn's list: what Blocked hides, and what its level refuses. */
  hidden: z.array(z.string().min(1)).readonly(),
  /** The tools a marked turn is held on, by action name; empty until the turn is marked. */
  held: z.array(z.string().min(1)).readonly(),
  /** The permission areas that are Blocked as a whole for the turn. */
  blockedAreas: z.array(z.string().min(1)).readonly(),
  /** What the turn is told about those areas, one line each, or `''`. */
  blockedNote: z.string(),
});

/** Which DorkOS tools a turn is shown. */
export type TurnRulesTools = z.infer<typeof TurnRulesToolsSchema>;

/** One permission area's state, for the few native checks that read one. */
const AreaStateSchema = z.enum(['blocked', 'ask', 'allowed']);

/** Repo hook and settings consent: digests a person let run, and those refused. */
const RepoConsentSchema = z.strictObject({
  allowed: z.array(z.string().min(1)).readonly(),
  refused: z.array(z.string().min(1)).readonly(),
});

/**
 * The rules object for one running turn. Field meanings follow the gate note's
 * §3 table; the folder and package rules (`mayRunGit` to `enabledExtensions`)
 * are the rows this step adds to it.
 */
export const TurnRulesSchema = z.strictObject({
  /** Always {@link TURN_RULES_LABEL}. */
  label: z.literal(TURN_RULES_LABEL),
  /** A counter that only rises within one run; a change is a higher version. */
  version: z.number().int().positive(),
  /** The computer the object is for. */
  computerId: z.string().min(1),
  /** The agent the turn runs as, by its home folder; `null` for a chat with no agent. */
  agentId: z.string().min(1).nullable(),
  /**
   * The run record's id. A Mac never holds an object without one: a send with
   * no run record is refused. Optional in the schema so a reader can refuse an
   * object that lacks it rather than fail to parse it.
   */
  runId: z.string().min(1).optional(),
  /** The chat the turn runs in. */
  sessionId: z.string().min(1),
  /** The bound the turn runs under, after the agent-level bound, carried ceilings and marks. */
  level: TurnPermissionCeilingSchema.nullable(),
  /**
   * The bounds a person or the agent's level set, with every mark and stranger's hold set
   * aside (`ownLevelBounds`): what "the chat is set to" means for asking.
   */
  ownBounds: TurnPermissionCeilingSchema.nullable(),
  /** `teammate` when a teammate's words started the chain, `owner` otherwise. */
  tier: z.enum(['owner', 'teammate']),
  /** The marks the turn carries; a mark raised while it runs is a new object. */
  marks: TurnRulesMarksSchema,
  /** What else the space keeps about outside words this turn may hold. */
  outsideText: TurnRulesOutsideTextSchema,
  /** Which DorkOS tools the turn is shown, and which hold it. */
  tools: TurnRulesToolsSchema,
  /** Whether a person set this chat to Full autonomy. */
  chosenFull: z.boolean(),
  /** Whether a card raised in this turn has nobody to answer it. */
  unattended: z.boolean(),
  /** Permission area states the shell guard reads, by area id. */
  areas: z.record(z.string().min(1), AreaStateSchema),
  /** Protected path globs, as `protected-paths.ts` lists them for this turn's level. */
  protectedPaths: z.array(z.string().min(1)).readonly(),
  /** This turn's protected roots (data folder, agent home, account folders). */
  roots: z.array(FolderSchema).readonly(),
  /** Folders a read skips the card in. */
  readFolders: z.array(FolderSchema).readonly(),
  /** Folders a held turn may not touch. */
  heldFolders: z.array(FolderSchema).readonly(),
  /** Standing "Always allow" rules for native tools, held on the space side. */
  nativeAllow: z.array(z.string().min(1)).readonly(),
  /** Repo hook and settings consent. */
  repoConsent: RepoConsentSchema,
  /** The version of the tools port's `list` answer, when one was given. */
  toolsVersion: z.string().min(1).nullable(),
  /** When the object stops being good, as epoch milliseconds; a Mac renews it with the run. */
  notAfter: z.number().int().nonnegative(),
  /** Whether the agent may run git in its working folder (`may-run-git.ts`). */
  mayRunGit: z.boolean(),
  /** The agent's own desk folder, when it has one (`turn-desk-check.ts`). */
  desk: FolderSchema.nullable(),
  /** Folders the agent's dev links point at. */
  devLinks: z.array(FolderSchema).readonly(),
  /** Package paths DorkOS trusts for this agent. */
  trustedPackagePaths: z.array(FolderSchema).readonly(),
  /** The mini apps enabled for this agent, by id. */
  enabledExtensions: z.array(z.string().min(1)).readonly(),
  /** Whether the agent is paused. C17 sets it; until then it is absent or false. */
  paused: z.boolean().optional(),
});

/** The rules object for one running turn. */
export type TurnRules = z.infer<typeof TurnRulesSchema>;

/** What a raise adds to a held object: the marks and outside-words facts true now. */
export type TurnRulesRaise = Pick<TurnRules, 'marks' | 'outsideText'> & {
  /** The tools that hold the turn now that it is marked. */
  readonly heldTools: readonly string[];
};

/**
 * An object with a raise added, never taken away: the marks are a union, each
 * outside-words fact stays true once it was, and the level is left as it is (a
 * mark lowers no level). A raise that adds nothing gives the same object back;
 * any other gives a new frozen one, one version up.
 *
 * @param rules - The held object.
 * @param raise - What is true now.
 */
export function raisedRules(rules: TurnRules, raise: TurnRulesRaise): TurnRules {
  const teammate = [...rules.marks.teammate];
  for (const origin of raise.marks.teammate) {
    if (!teammate.some((o) => o.roomId === origin.roomId && o.authorId === origin.authorId)) {
      teammate.push({ ...origin });
    }
  }
  const outsider = rules.marks.outsider || raise.marks.outsider;
  const had = rules.outsideText;
  const outsideText = {
    note: had.note || raise.outsideText.note,
    letThrough: had.letThrough || raise.outsideText.letThrough,
    chatRead: had.chatRead || raise.outsideText.chatRead,
  };
  const held = [...new Set([...rules.tools.held, ...raise.heldTools])];
  if (
    held.length === rules.tools.held.length &&
    outsider === rules.marks.outsider &&
    teammate.length === rules.marks.teammate.length &&
    outsideText.note === had.note &&
    outsideText.letThrough === had.letThrough &&
    outsideText.chatRead === had.chatRead
  ) {
    return rules;
  }
  return deepFreeze({
    ...structuredClone(rules),
    version: rules.version + 1,
    tier: teammate.length > 0 ? 'teammate' : rules.tier,
    marks: { outsider, teammate },
    outsideText,
    tools: { ...rules.tools, held },
  });
}

/**
 * Freeze a value and everything inside it, so runtime code holding it can
 * change nothing.
 *
 * @param value - A plain-data value.
 */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  }
  return value;
}

/**
 * The bounds of a ceiling that set what a chat is allowed to be, with every
 * mark and stranger's hold set aside: what "set to" means for asking
 * (DOR-3394).
 *
 * The agent's own level travels as a plain level bound in the turn's ceiling
 * (DOR-3175), and so does another of the owner's agents' unmarked level. Both
 * are kept: an agent a person set to Ask is never Full here, whatever its chat
 * or schedule stores. Dropped: the `runtime-default` bound (a stranger, a
 * sender nobody can vouch for, a continuation's hold), an empty list, and any
 * level that carries the outsider or a teammate mark. `undefined` when nothing
 * is left.
 *
 * Kept here, beside the rules object, because both sides read it and it is
 * pure: no I/O and no state, only the ceiling it is handed. The space side
 * fills `ownBounds` with it; the computer side holds background work to it
 * ({@link chosenModeWithinCarriedBound}).
 *
 * @param ceiling - The ceiling a turn, or its background work, carries.
 */
export function ownLevelBounds(
  ceiling: TurnPermissionCeiling | undefined
): TurnPermissionCeiling | undefined {
  if (ceiling === undefined) return undefined;
  const bounds = (Array.isArray(ceiling) ? ceiling : [ceiling]) as readonly TurnPermissionBound[];
  const kept = bounds.filter((bound): bound is TurnPermissionLevel => {
    if (typeof bound !== 'object' || bound === null) return false;
    const level = bound as TurnPermissionLevel;
    return level.outsider !== true && level.teammate === undefined;
  });
  if (kept.length === 0) return undefined;
  return kept.length === 1 ? kept[0]! : (kept as TurnPermissionCeiling);
}

/**
 * The background bound (spec `computer-side-starts-alone` §5.2, Security's
 * condition C1): a mode already read from the turn's rules object, held
 * further to the own bounds of the ceiling that background work an earlier
 * turn left running still carries. The rules object is the turn's; this
 * bound is the warm process's, so it is applied on the computer side, after
 * the object answers. Clamping never raises a mode.
 *
 * @param declared - The runtime's own mode descriptors.
 * @param mode - The mode the rules object answered.
 * @param carried - The ceiling background work carries, if any.
 */
export function chosenModeWithinCarriedBound(
  declared: DeclaredModes,
  mode: string | undefined,
  carried: TurnPermissionCeiling | undefined
): string | undefined {
  return chosenModeWithinRules(declared, mode, { ownBounds: ownLevelBounds(carried) ?? null });
}

/**
 * The active mode within the bounds a person or the agent's level set, before
 * marks and stranger holds, read from a rules object. An unknown mode stays
 * unknown.
 *
 * @param declared - The runtime's own mode descriptors.
 * @param mode - The mode the turn runs in, before any bound.
 * @param rules - The turn's rules object; none means no bound.
 */
export function chosenModeWithinRules(
  declared: DeclaredModes,
  mode: string | undefined,
  rules: Pick<TurnRules, 'ownBounds'> | undefined
): string | undefined {
  if (mode === undefined || !declared.values.some((entry) => entry.id === mode)) return mode;
  const own = rules?.ownBounds ?? undefined;
  return own === undefined
    ? mode
    : clampModeToCeiling(declared, mode, own as TurnPermissionCeiling);
}
