/**
 * Which DorkOS tools a turn is shown, read by the computer side from the turn's rules object (C23b
 * part 3, Security's ruling C). The space computes the list when the turn starts, since what an
 * agent may do is its to say. Hiding is a courtesy: the space's gate still decides every call.
 *
 * A turn with no list, because no object is held or the space could not compute one, is shown no
 * DorkOS tool at all. An empty list the space did compute hides nothing.
 *
 * @module services/runtimes/shared/policy/turn-tools-held
 */
import { PERMISSION_AREA_IDS, type PermissionAreaId } from '@dorkos/shared/permissions';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import { heldRulesOf } from './turn-chosen-mode.js';
import type { MarkedTurn } from './turn-marks-held.js';

/** A test for a tool name. Not a set: a missing list hides names nobody can enumerate. */
export type ToolNameTest = Pick<ReadonlySet<string>, 'has'>;

/** What a turn is shown of DorkOS's tools. */
export interface ShownTools {
  /** The tools left out of its list. */
  readonly hidden: ToolNameTest;
  /** The areas that are Blocked for it, whose tool docs are left out too. */
  readonly blockedAreas: readonly PermissionAreaId[];
  /** What it is told about those areas, or `''`. */
  readonly blockedNote: string;
}

const NOTHING_SHOWN: ShownTools = {
  hidden: { has: () => true },
  blockedAreas: PERMISSION_AREA_IDS,
  blockedNote: '',
};

/** Every tool shown: the context viewer's template, which shows each block an agent can get. */
export const EVERYTHING_SHOWN: ShownTools = {
  hidden: { has: () => false },
  blockedAreas: [],
  blockedNote: '',
};

/**
 * What one computed list shows.
 *
 * @param tools - The space's list, or `undefined` when there is none.
 */
export function shownTools(tools: Omit<TurnRulesTools, 'held'> | undefined): ShownTools {
  if (tools?.built !== true) return NOTHING_SHOWN;
  const blocked = new Set(tools.blockedAreas);
  return {
    hidden: new Set(tools.hidden),
    blockedAreas: PERMISSION_AREA_IDS.filter((area) => blocked.has(area)),
    blockedNote: tools.blockedNote,
  };
}

/**
 * What a turn is shown, from the object it holds.
 *
 * @param turn - The turn.
 */
export function turnShownTools(turn: MarkedTurn): ShownTools {
  return shownTools(heldRulesOf(turn.ids, turn.runId)?.tools);
}
