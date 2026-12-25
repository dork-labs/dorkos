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
} from '@dorkos/shared/turn-rules';
import { choseFullAutonomy } from '../full-autonomy.js';
import { marksAtBuild } from './held-marks.js';
import {
  NO_MARKS,
  marksOfCeiling,
  mergeMarks,
  teammateOrigins,
  type TurnMarks,
} from '../turn-marks.js';

/** How long a Mac's rules object is good for before the run renews it. */
export const TURN_RULES_LEASE_MS = 5 * 60_000;

/** What the builder reads about one turn. */
export interface TurnRulesInput {
  /** This computer's own id. */
  computerId: string;
  /** The run record the object binds to; absent when the send had none. */
  runId?: string;
  /** The chat the turn runs in. */
  sessionId: string;
  /** The agent, by its home folder, when the chat has one. */
  agentId?: string | null;
  /** The home the turn's agent-wide marks are read under, when it runs as an agent. */
  home?: string;
  /** The bound the turn is sent with, after the agent-level bound and marks. */
  permissionCeiling?: TurnPermissionCeiling;
  /**
   * Marks the turn carries beside its bound (`marksForTurn`: carried from the
   * work it continues, or from its origin). They add to the bound's own; none
   * is ever taken away.
   */
  marks?: TurnMarks;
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
  const kept = marksAtBuild(input.sessionId, input.home);
  const marks = [
    ceiling === undefined ? NO_MARKS : marksOfCeiling(ceiling),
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
