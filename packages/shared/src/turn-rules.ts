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
import type { TurnPermissionCeiling } from './agent-runtime.js';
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
   * The run record's id. Absent when the send had no run record; a reader then
   * refuses the object and falls back to its old reader.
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
  /** The marks the turn carries. */
  marks: TurnRulesMarksSchema,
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
 * The active mode within the bounds a person or the agent's level set, before
 * marks and stranger holds: the answer `chosenModeWithinOwnBounds` gives, read
 * from a rules object. An unknown mode stays unknown.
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
