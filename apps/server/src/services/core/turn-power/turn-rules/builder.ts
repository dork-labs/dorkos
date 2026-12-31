/**
 * The space side's builder of a turn's rules object (spec
 * `computer-side-starts-alone` §5.2, gate note §6 step 1): it assembles a
 * deeply frozen `TurnRules` from today's readers, so a runtime reads one
 * object instead of reaching into `core/turn-power` itself.
 *
 * It changes no decision: every field is what the reader it comes from
 * answers today. The fields no runtime reads through the object yet (areas,
 * protected paths and roots, read and held folders, standing rules, repo
 * consent, the folder and package rules) start empty; the step that repoints
 * their reader fills them, and that reader must refuse an empty list.
 *
 * @module services/core/turn-power/turn-rules/builder
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import {
  TURN_RULES_LABEL,
  deepFreeze,
  ownLevelBounds,
  type TurnRules,
  type TurnRulesTools,
} from '@dorkos/shared/turn-rules';
import { choseFullAutonomy } from '../full-autonomy.js';
import { marksAtBuild } from './held-marks.js';
import {
  NO_MARKS,
  marksForTurn,
  mergeMarks,
  teammateOrigins,
  type TurnMarks,
} from '../turn-marks.js';

/** How long a Mac's rules object is good for before the run renews it. */
export const TURN_RULES_LEASE_MS = 5 * 60_000;

/** A turn the space computed no list for: its reader hides every gated tool. */
const NO_TOOL_LIST: Omit<TurnRulesTools, 'held'> = {
  built: false,
  hidden: [],
  blockedAreas: [],
  blockedNote: '',
};

/** What the builder reads about one turn. */
export interface TurnRulesInput {
  /** This computer's own id. */
  computerId: string;
  /** The run record the object binds to; absent when the send had none. */
  runId?: string;
  /** The chat the turn runs in, by the id it was sent under. */
  sessionId: string;
  /** Every id that chat goes by, `sessionId` one of them: what is kept under any of them counts. */
  chatIds: readonly string[];
  /** The agent, by its home folder, when the chat has one. */
  agentId?: string | null;
  /** The home the turn's agent-wide marks are read under, when it runs as an agent. */
  home?: string;
  /** The bound the turn is sent with, after the agent-level bound and marks. */
  permissionCeiling?: TurnPermissionCeiling;
  /** The bound is a continuation's hold, which holds the power and marks nothing (DOR-3203). */
  continuationHold?: true;
  /**
   * Marks the turn carries beside its bound (`marksForTurn`: carried from the
   * work it continues, or from its origin). They add to the bound's own; none
   * is ever taken away.
   */
  marks?: TurnMarks;
  /** Whether it is a clean turn elsewhere that has not started yet (`marksAtBuild`). */
  cleanStart?: boolean;
  /** Which DorkOS tools the turn is shown; none given means every gated tool is hidden. */
  tools?: Omit<TurnRulesTools, 'held'>;
  /** The tools that hold a marked turn; in the object once the turn is marked. */
  heldTools?: readonly string[];
  /** Whether nobody can answer a card in this turn. */
  unattended?: boolean;
  /** The version; 1 for a new run. */
  version?: number;
  /** The moment it is built, as epoch milliseconds. */
  now?: number;
}

/**
 * Build one turn's rules object from today's readers, deeply frozen.
 *
 * @param input - The turn the object is for.
 */
export function buildTurnRules(input: TurnRulesInput): TurnRules {
  const ceiling = input.permissionCeiling;
  // What the space's own stores say now; one that cannot be read throws, so the send is refused.
  const kept = marksAtBuild(input.chatIds, input.home, input.cleanStart);
  const marks = [
    marksForTurn({
      ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
      ...(input.continuationHold ? { continuationHold: true } : {}),
    }),
    input.marks ?? NO_MARKS,
    kept.marks,
  ].reduce(mergeMarks, NO_MARKS);
  const teammate = teammateOrigins(marks).map((origin) => ({ ...origin }));
  const chosenFull = choseFullAutonomy(input.sessionId);
  const rules: TurnRules = {
    label: TURN_RULES_LABEL,
    version: input.version ?? 1,
    computerId: input.computerId,
    agentId: input.agentId ?? null,
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    sessionId: input.sessionId,
    level: ceiling === undefined ? null : structuredClone(ceiling),
    ownBounds: structuredClone(ownLevelBounds(ceiling)) ?? null,
    tier: teammate.length > 0 ? 'teammate' : 'owner',
    marks: { outsider: marks.outsider === true, teammate },
    outsideText: {
      ...kept.outsideText,
      chatRead: kept.outsideText.chatRead || marks.outsider === true,
    },
    tools: {
      ...structuredClone(input.tools ?? NO_TOOL_LIST),
      held: marks.outsider === true ? [...(input.heldTools ?? [])] : [],
    },
    chosenFull,
    unattended: input.unattended === true,
    areas: {},
    protectedPaths: [],
    roots: [],
    readFolders: [],
    heldFolders: [],
    nativeAllow: [],
    repoConsent: { allowed: [], refused: [] },
    toolsVersion: null,
    notAfter: (input.now ?? Date.now()) + TURN_RULES_LEASE_MS,
    mayRunGit: false,
    desk: null,
    devLinks: [],
    trustedPackagePaths: [],
    enabledExtensions: [],
  };
  return deepFreeze(rules);
}
