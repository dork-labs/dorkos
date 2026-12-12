/**
 * What a person SET each conversation to, apart from any ceiling its turn carries, and whether
 * anybody can be asked in it (DOR-3394, the product owner's rule).
 *
 * A chat set to Full autonomy asks nobody anything, with one exception (DOR-3683): a turn that
 * read an outsider's words still asks before a connected-app action that reaches people outside
 * the team or cannot be undone (a send, an event change, a destructive action). The
 * connector gates read that (`permission-enforcement.ts`, `destructive-hold-window.ts`); this
 * module only says which chats are Full. An outsider's mark, a carried ceiling or a
 * stranger's hold bounds the level a turn is recorded at (`turn-levels.ts`), and the permission
 * gate used to read that bounded level as a reason to put a card in front of a person. It now
 * asks here first: the level the chat itself is set to, the person's choice or the agent's level
 * it follows (DOR-3175), never lowered by a mark. Below Full every ask stays as it was, except
 * that a turn nobody is watching is refused at once instead of raising a card nobody can answer.
 *
 * When a marked turn in a Full chat does something a marked turn below Full is asked about (a
 * draft or a label in a connected app, a standing change), one Activity line says so: no card was shown,
 * so the record is how a person finds it afterwards. The same holds for what a marked turn below
 * Full is refused (DOR-3412): at Full the mark refuses nothing and writes the line instead, except
 * the three refusals every level keeps (an agent changing its own level or standing grants,
 * revealing a secret DorkOS holds, and a limit a person set), which never read this module.
 *
 * Kept in memory, like the turn levels it is written beside, and bounded the same way. A chat this
 * process ran no turn on reads as not Full and as attended: the strict answer for asking, and the
 * ordinary one for waiting.
 *
 * @module services/core/turn-power/full-autonomy
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { sessionPath } from '@dorkos/shared/session-link';
import { clampModeToCeiling, type DeclaredModes } from '@dorkos/shared/permission-semantics';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { MARKED_TURN_REASON } from './marked-turn-copy.js';

/** How many conversations each set remembers, oldest dropped first. */
const MEMORY = 10_000;

/** Conversations whose latest turn ran in a chat set to Full autonomy. */
const fullChats = new Set<string>();
/** Conversations whose latest turn has nobody to ask (a scheduled run, an automatic carry-over). */
const unattendedChats = new Set<string>();

/** Add or drop one key, keeping the set bounded and the key newest. */
function keep(set: Set<string>, key: string, on: boolean): void {
  set.delete(key);
  if (!on) return;
  set.add(key);
  if (set.size > MEMORY) set.delete(set.values().next().value!);
}

/**
 * Whether a level is Full autonomy: it never asks and reaches everything, on whichever runtime
 * declared it (Claude Code's `bypassPermissions`, Codex's `danger-full-access`).
 *
 * @param level - A level, or nothing.
 */
export function isFullLevel(
  level: Pick<TurnPermissionLevel, 'asks' | 'reach'> | undefined
): boolean {
  return level !== undefined && level.asks === 'never' && level.reach === 'everything';
}

/**
 * The bounds of a ceiling that set what a chat is allowed to be, with every mark and stranger's
 * hold set aside: what "set to" means for asking (DOR-3394).
 *
 * The agent's own level travels as a plain level bound in the turn's ceiling (DOR-3175,
 * `agent-level-bound.ts`), and so does another of the owner's agents' unmarked level. Both are
 * kept: an agent a person set to Ask is never Full here, whatever its chat or schedule stores.
 * Dropped: the `runtime-default` bound (a stranger, a sender nobody can vouch for, a
 * continuation's hold), an empty list, and any level that carries the outsider or a teammate
 * mark. `undefined` when nothing is left.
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
 * The active choice within person and agent bounds, before marks and stranger holds.
 * An unknown choice stays unknown.
 *
 * @param declared - The runtime's own mode descriptors.
 * @param mode - The choice for the active turn.
 * @param ceilings - Current turn and any carried background bounds.
 */
export function chosenModeWithinOwnBounds(
  declared: DeclaredModes,
  mode: string | undefined,
  ...ceilings: readonly (TurnPermissionCeiling | undefined)[]
): string | undefined {
  if (mode === undefined || !declared.values.some((entry) => entry.id === mode)) return mode;
  let chosen = mode;
  for (const ceiling of ceilings) {
    const own = ownLevelBounds(ceiling);
    if (own !== undefined) chosen = clampModeToCeiling(declared, chosen, own);
  }
  return chosen;
}

/**
 * Record what the chat a turn runs in is set to, and whether anybody can be asked in it. Called by
 * the turn-level seam on every send, beside the turn's own (bounded) level.
 *
 * @param sessionId - The id the turn was sent under.
 * @param chosen - The level the chat is set to, with no ceiling applied.
 * @param nobodyToAsk - Whether the turn runs with nobody to answer a card.
 */
export function noteChosenTurn(
  sessionId: string,
  chosen: TurnPermissionLevel,
  nobodyToAsk: boolean
): void {
  keep(fullChats, sessionId, isFullLevel(chosen));
  keep(unattendedChats, sessionId, nobodyToAsk);
}

/**
 * Carry both answers to the id a runtime renamed a conversation to mid-turn. The turn under `from`
 * is the latest, so its answers replace whatever `to` held from an older turn, a "no" included
 * (DOR-4606): an older Full under `to` never outlives a newer turn below it.
 *
 * @param from - The id the turn was sent under.
 * @param to - The id the runtime renamed it to.
 */
export function aliasChosenTurn(from: string, to: string): void {
  if (from === to) return;
  keep(fullChats, to, fullChats.has(from));
  keep(unattendedChats, to, unattendedChats.has(from));
}

/**
 * Whether the chat a call came from is set to Full autonomy. `false` for no chat, or one this
 * process ran no turn on.
 *
 * @param sessionId - The calling chat, when the surface verified one.
 */
export function choseFullAutonomy(sessionId: string | null | undefined): boolean {
  return typeof sessionId === 'string' && fullChats.has(sessionId);
}

/**
 * Whether a card raised now in this chat has nobody to answer it. `false` for no chat.
 *
 * @param sessionId - The calling chat, when the surface verified one.
 */
export function turnHasNobodyToAsk(sessionId: string | null | undefined): boolean {
  return typeof sessionId === 'string' && unattendedChats.has(sessionId);
}

/**
 * What a call that would raise a card is told when nobody can answer it: it fails at once, and
 * says how to get it done. When the turn's mark is why it asks (DOR-3969's `forOutsideWords`, set
 * only when the turn read words DorkOS can't vouch for), it says so, so the agent does not take
 * the refusal for its own level or a permission a person set (DOR-4678).
 *
 * @param title - The action's title.
 * @param permission - The permission the call resolved to, if any.
 */
export function nobodyToAskMessage(
  title: string,
  permission?: { readonly forOutsideWords?: true } | null
): string {
  // A mark asks whatever a person set (`alwaysAsks`, `markedTurnCardArea`), so no standing
  // permission lets it through: only a watched run can.
  if (permission?.forOutsideWords)
    return (
      `"${title}" needs a person's OK because ${MARKED_TURN_REASON}, and nobody is watching ` +
      'this run, so it was refused without asking. Leave it for a run a person is watching.'
    );
  return (
    `"${title}" needs a person's OK, and nobody is watching this run, so it was refused ` +
    'without asking. Leave it for a run a person is watching, or ask them to allow it.'
  );
}

/**
 * Drop everything recorded. Test-only seam.
 *
 * @internal Exported for testing.
 */
export function resetChosenTurns(): void {
  fullChats.clear();
  unattendedChats.clear();
}

let activity: Pick<ActivityService, 'emit'> | undefined;

/**
 * Wire (or clear) where the line for a marked Full turn's action is written. Called once at boot.
 *
 * @param next - The Activity log; `undefined` clears it.
 */
export function setMarkedFullActivity(next: Pick<ActivityService, 'emit'> | undefined): void {
  activity = next;
}

/** Report a turn's setup changes without attributing their authorship to the agent. */
export function recordSetupObservation(
  sessionId: string,
  runtimeLabel: string,
  changed: readonly string[]
): void {
  void activity?.emit({
    actorType: 'system',
    actorLabel: 'DorkOS',
    category: 'agent',
    eventType: 'agent.setup_changed',
    resourceType: 'action',
    resourceId: 'files.own-folder',
    summary: `Detected setup file changes during this ${runtimeLabel} turn.`,
    linkPath: sessionPath({ session: sessionId }),
    metadata: {
      sessionId,
      changed: changed.slice(0, 50),
      changedCount: changed.length,
      seenAt: 'turn-end',
    },
  });
}

/** One action a marked turn in a Full chat ran without asking. */
export interface MarkedFullAction {
  /** The capability id or hand-registered tool name. */
  actionId: string;
  /** Its title, as a person reads it. */
  title: string;
  /** The agent, by its home folder, when known. */
  agentPath?: string;
  /** What to call the agent. */
  agentName?: string;
  /** The chat it ran in, when known. */
  sessionId?: string;
  /** Set when the action was refused, as a keeper is at every level (DOR-3417), not run. */
  refused?: true;
  /**
   * Set when the action ran because it only turned a person's settings down, at Full (DOR-3426),
   * a marked turn or not.
   */
  tightened?: true;
  /**
   * For a refusal or a tightening: whether the turn read outside words. A person's setting is refused at Full in
   * an unmarked turn too (DOR-3426), and its line must not say the turn read anything.
   */
  marked?: boolean;
}

/**
 * Write the one Activity line for an action a marked turn in a Full chat ran without asking.
 * Never throws, and never names the action's arguments.
 *
 * @param action - What ran, and who ran it.
 */
export function recordMarkedFullAction(action: MarkedFullAction): void {
  if (!activity) return;
  const who = action.agentName ?? 'An agent';
  void activity.emit({
    actorType: 'agent',
    ...(action.agentPath ? { actorId: action.agentPath } : {}),
    actorLabel: who,
    category: 'agent',
    eventType: 'agent.marked_full_action',
    resourceType: 'capability',
    resourceId: action.actionId,
    resourceLabel: action.title,
    summary: action.tightened
      ? `${who} ran "${action.title}" without asking: it only turned a setting a person owns ` +
        'down, at Full autonomy'
      : action.refused
        ? action.marked === false
          ? `${who} was refused "${action.title}": only a person can change that setting, and ` +
            'Full autonomy asks nobody'
          : `${who} was refused "${action.title}": this turn read words from outside, and an ` +
            'agent never changes its own level or grants that way'
        : `${who} ran "${action.title}" without asking: its chat is set to Full autonomy, and this ` +
          'turn read words from outside',
    ...(action.sessionId ? { linkPath: sessionPath({ session: action.sessionId }) } : {}),
    metadata: {
      actionId: action.actionId,
      ...(action.refused ? { refused: true, marked: action.marked !== false } : {}),
      ...(action.tightened ? { tightened: true, marked: action.marked !== false } : {}),
      ...(action.agentPath ? { agentPath: action.agentPath } : {}),
      ...(action.sessionId ? { sessionId: action.sessionId } : {}),
    },
  });
}

/**
 * Whether a marked turn may do what a marked turn below Full is refused: only in a chat set to Full
 * (DOR-3412), and then the Activity line is written here. Call it only once the turn is known to be
 * marked, and never for one of the three refusals every level keeps.
 *
 * @param action - What the turn is about to run, and who runs it; `sessionId` names the chat.
 * @returns `true` when the call goes on (Full, line written), `false` when it is refused.
 */
export function markedTurnRunsAtFull(action: MarkedFullAction): boolean {
  if (!choseFullAutonomy(action.sessionId)) return false;
  recordMarkedFullAction(action);
  return true;
}

/** One thing a chat at Full autonomy did that a chat below Full is held or refused for. */
export interface FullAction {
  /** A short, stable id for what it was, such as `workspace.create`. */
  actionId: string;
  /** What it did, as a person reads it after the agent's name ("made the workspace p/w1"). */
  did: string;
  /** The limit a chat below Full meets there ("its repository's settings failed DorkOS's check"). */
  limit: string;
  /** The agent, by its home folder, when known. */
  agentPath?: string;
  /** What to call the agent. */
  agentName?: string;
  /** The chat it ran in, when known. */
  sessionId?: string;
  /**
   * The whole sentence, when the one about a chat does not fit: something the Full PRESET let
   * through, outside any chat (a package's hooks, DOR-3422).
   */
  summary?: string;
  /** Extra facts for the row, never secrets and never command text. */
  facts?: Record<string, unknown>;
}

/**
 * Write the one Activity line for something a chat at Full autonomy did that a chat below Full
 * is held or refused for (the owner's rule: Full has no limits, and the record is how a person
 * finds it afterwards). Never throws.
 *
 * @param action - What it did, the limit it went past, and who did it.
 */
export function recordFullAction(action: FullAction): void {
  if (!activity) return;
  const who = action.agentName ?? 'An agent';
  void activity.emit({
    actorType: 'agent',
    ...(action.agentPath ? { actorId: action.agentPath } : {}),
    actorLabel: who,
    category: 'agent',
    eventType: 'agent.full_action',
    resourceType: 'action',
    resourceId: action.actionId,
    resourceLabel: action.did,
    summary:
      action.summary ??
      `${who} ${action.did} without being held: its chat is set to Full autonomy. Below Full, ` +
        `${action.limit}.`,
    ...(action.sessionId ? { linkPath: sessionPath({ session: action.sessionId }) } : {}),
    metadata: {
      ...action.facts,
      actionId: action.actionId,
      ...(action.agentPath ? { agentPath: action.agentPath } : {}),
      ...(action.sessionId ? { sessionId: action.sessionId } : {}),
    },
  });
}
