/**
 * The permission level a `session_start` launch runs at (spec
 * `inherited-start-permission`, ADR `261004-235818`): the calling chat's own
 * live level or lower, never higher.
 *
 * The ceiling comes only from server-bound state — the calling chat's live
 * `AgentSession.permissionMode` read at call time, its stored settings row, its
 * runtime's declared default — and never from the tool's input. Levels are
 * compared by what each runtime DECLARES its modes do (`isNoLooserThan`), never
 * by id, so the rule holds when the new chat runs on another runtime.
 *
 * @module services/conversations/chat-messages/spin-off/session-start-permission
 */
import type {
  AgentRuntime,
  PermissionModeDescriptor,
  PermissionStop,
} from '@dorkos/shared/agent-runtime';
import {
  actsWithoutAsking,
  isNoLooserThan,
  isSilentReadOnly,
  resolveStopMode,
} from '@dorkos/shared/permission-semantics';
import { logError, logger } from '../../../../lib/logger.js';
import type { StartServices } from './start-services.js';
import {
  readAgentExecutionDefaults,
  resolveUnattendedDefaultStop,
} from '../../../session/resolution/resolve-session-defaults.js';
import {
  chatModeWord,
  CLAUDE_AUTO_MODE_ID as AUTO_MODE_ID,
  CLAUDE_AUTO_FALLBACK_MODE_ID as AUTO_FALLBACK_MODE_ID,
  CLAUDE_NEVER_ASK_MODE_ID as NEVER_ASK_MODE_ID,
  isClaudePersonOnlyMode as isPersonOnlyMode,
} from '@dorkos/shared/permissions';

type Registry = Pick<StartServices['runtimeRegistry'], 'has' | 'get' | 'getSessionSettings'>;

/** A runtime DorkOS cannot name: it declares no modes, so its ceiling is {@link FLOOR}. */
export const UNKNOWN_RUNTIME = '';

/**
 * How a calling chat's mode is carried onto a chat on ANOTHER runtime: a CLOSED table, by the
 * calling chat's runtime, of the dial position each of its modes sits at (Security S2, C9b). The
 * new chat inherits the mode its own runtime declares at that position. A mode not on the table,
 * or a runtime not on it, inherits the strictest mode the new chat's runtime declares. Full is on
 * no row: on another runtime it is granted only when named. A chat on the same runtime inherits
 * its own mode id, as before, and every grant still fits under the ceiling.
 */
const CROSS_RUNTIME_STOPS: Readonly<Record<string, Readonly<Record<string, PermissionStop>>>> =
  Object.freeze({
    'claude-code': Object.freeze({ default: 'ask', acceptEdits: 'act' }),
  });

/**
 * The level held when nothing better is known: reads only. What a ceiling falls
 * back to when neither the caller's mode nor its runtime's default can be
 * resolved, so a broken lookup can only make the answer stricter.
 */
const FLOOR: Pick<PermissionModeDescriptor, 'asks' | 'reach'> = { asks: 'always', reach: 'read' };

/** What {@link FLOOR} is called in a refusal. */
const FLOOR_LABEL = 'Read only';

/** The permission level a started session was granted, or runs at. */
export interface SessionStartPermission {
  /** The mode id it runs at, on its own runtime. */
  mode: string;
  /** That mode's name, as its runtime declares it. */
  label: string;
  /** The calling chat's mode at the moment of the start, or `null` with no chat. */
  callerMode: string | null;
  /** Whether it runs at the calling chat's level exactly (false with no chat). */
  sameAsCaller: boolean;
}

/** The chat a call is made from, as the server knows it. */
export interface CallingChat {
  /** Its id, or null when the live session has none yet. */
  sessionId: string | null;
  /** Its live permission mode, or null when the live session object has none. */
  permissionMode: string | null;
  /** The runtime it runs on. */
  runtime: string;
  /**
   * Whether the chat is SET to "Never ask", whatever its turn runs at. A
   * stricter ceiling can hold the turn to Plan, which asks; a chat set to never
   * ask still starts only chats that cannot ask.
   */
  neverAsks?: boolean;
  /**
   * Whether the chat is SET to Full autonomy (DOR-3394), whatever a mark or a stranger's hold
   * launched its turn at. `permissionMode` is then the Full mode itself, and a start from it is
   * not capped by the mark: it carries the mark on, never a lower level.
   */
  chosenFull?: boolean;
}

/**
 * What held a ceiling below the calling chat's own level: the chat or its agent
 * read messages from others (a mark), a person set the agent lower, or the
 * server could not find the chat's level and fell back to its runtime default.
 */
type CeilingHold = 'marked' | 'person-set' | 'unknown-level';

/** The highest level a call may start a chat at. */
interface Ceiling {
  /** The level, as asking and reach. */
  level: Pick<PermissionModeDescriptor, 'asks' | 'reach'>;
  /** What to call it in a refusal. */
  label: string;
  /**
   * The mode id an absent `permissionMode` inherits: the caller's own, or the
   * fallback the ceiling resolved to. Null when there is none to inherit.
   */
  inheritId: string | null;
  /**
   * The calling chat's ACTUAL mode id, as recorded on the start — never a
   * fallback standing in for it. Null with no chat, or when none is known.
   */
  callerMode: string | null;
  /** Whether the level IS the caller's own declared mode, not a fallback. */
  exact: boolean;
  /** Whether the call came from a chat, which decides how a refusal reads. */
  inChat: boolean;
  /** The runtime {@link inheritId} is a mode of. */
  runtime: string;
  /** Whether the calling chat never asks: set to, or running at, "Never ask". */
  neverAsks: boolean;
  /**
   * Whether the level is the chat's LIVE mode, read at call time, rather than
   * its stored row or a fallback. Only a live Full is passed on unnamed.
   */
  live: boolean;
  /**
   * Why the level is below the chat's own, when it is (DOR-3386): a refusal
   * names the real reason instead of saying the chat "runs at" a level it was
   * only held to. Absent when the level is the chat's own.
   */
  heldBy?: CeilingHold;
  /** With no chat: the calling agent has no level set, so a refusal says where to set one. */
  noLevelSet?: boolean;
}

/**
 * What decides how far an unmarked start may go (DOR-3147, Security's scope),
 * read by the caller from server-bound state.
 */
export interface StartLevelFacts {
  /**
   * What a person set for the calling agent's Files & commands, else the
   * configured default; `null` when neither names one, `'unknown'` when it
   * cannot be read. An unmarked start never goes above it, and an unknown one
   * passes no Full on unnamed.
   */
  personSetStop: PermissionStop | null | 'unknown';
  /**
   * Whether Full may be passed on unnamed at all: false for an agent held as
   * it is, and for a call that raises an approval card, whose card shows only
   * the arguments sent.
   */
  fullUnnamedAllowed: boolean;
}

/** The modes a registered runtime declares, or an empty list. */
function declaredModes(
  runtimeRegistry: Registry,
  runtimeType: string
): {
  values: readonly PermissionModeDescriptor[];
  default?: string;
} {
  if (!runtimeRegistry.has(runtimeType)) return { values: [] };
  const modes = runtimeRegistry.get(runtimeType).getCapabilities().permissionModes;
  return modes?.supported ? modes : { values: [] };
}

/**
 * The stored mode of a chat whose live session object is gone, or null.
 *
 * A stored Auto reads as Default: with no live launch, nothing has confirmed
 * Auto for the chat's model (Claude Code checks this on its live turn).
 */
async function storedModeOf(
  runtimeRegistry: Registry,
  sessionId: string | null
): Promise<string | null> {
  if (!sessionId) return null;
  try {
    const stored = (await runtimeRegistry.getSessionSettings(sessionId))?.permissionMode ?? null;
    return stored === AUTO_MODE_ID ? AUTO_FALLBACK_MODE_ID : stored;
  } catch (err) {
    logger.warn("[session_start] could not read the calling chat's settings", {
      sessionId,
      ...logError(err),
    });
    return null;
  }
}

/**
 * The ceiling of a call (spec `inherited-start-permission` §2), from server-bound
 * state only:
 *
 * 1. In a chat: the mode its turn runs at, read at call time.
 * 2. In a chat with no live mode: its stored settings row.
 * 3. Neither, or an id its runtime does not declare: that runtime's declared
 *    default, and {@link FLOOR} when even that cannot be found. Fails closed.
 * 4. No chat at all: the calling agent's own Files & commands stop, as the new
 *    chat's runtime declares it; {@link FLOOR}, the lowest level, when the agent
 *    has no stop or the runtime declares no mode there (spec `send-to-an-agent`
 *    §12.4: the caller's own level, never a fixed cap). Unnamed, that start
 *    runs at the runtime's strictest mode. A runtime with no read-only mode has
 *    that strictest mode as its lowest level, for an agent with no stop.
 */
async function ceilingOf(
  runtimeRegistry: Registry,
  chat: CallingChat | null,
  noChat: { stop: PermissionStop | null; runtimeType: string }
): Promise<Ceiling> {
  if (!chat) {
    const values = declaredModes(runtimeRegistry, noChat.runtimeType).values;
    const ownStop = resolveStopMode(noChat.stop, values);
    const found = ownStop ? values.find((m) => m.id === ownStop) : undefined;
    const base = {
      callerMode: null,
      exact: false,
      inChat: false,
      neverAsks: false,
      live: false,
      runtime: noChat.runtimeType,
      noLevelSet: noChat.stop === null,
    };
    if (found) return { ...base, level: found, label: found.label, inheritId: null };
    // Unnamed, the start takes the strictest mode that fits under the floor.
    const lowest = strictestMode(values);
    const inheritId = lowest && isNoLooserThan(FLOOR, lowest) ? lowest.id : null;
    // No mode there reads only: its strictest is as low as it goes, and never past its `act` mode.
    const act = values.find((m) => m.id === resolveStopMode('act', values));
    if (noChat.stop === null && lowest && !inheritId && act && isNoLooserThan(act, lowest)) {
      return { ...base, level: lowest, label: lowest.label, inheritId: lowest.id };
    }
    return { ...base, level: FLOOR, label: FLOOR_LABEL, inheritId };
  }
  const modes = declaredModes(runtimeRegistry, chat.runtime);
  const id = chat.permissionMode ?? (await storedModeOf(runtimeRegistry, chat.sessionId));
  const own = id ? modes.values.find((m) => m.id === id) : undefined;
  if (own) {
    return {
      level: own,
      label: own.label,
      inheritId: own.id,
      callerMode: own.id,
      exact: true,
      inChat: true,
      runtime: chat.runtime,
      neverAsks: chat.neverAsks === true || isPersonOnlyMode(own.id),
      live: chat.permissionMode !== null,
    };
  }
  const fallback = modes.values.find((m) => m.id === modes.default);
  const base = {
    callerMode: id ?? null,
    exact: false,
    inChat: true,
    runtime: chat.runtime,
    neverAsks: chat.neverAsks === true || isPersonOnlyMode(id ?? undefined),
    live: false,
    // Only a chat with no live and no saved level is "could not find": a level
    // its runtime does not declare is known, and keeps the plain refusal.
    ...(id ? {} : { heldBy: 'unknown-level' as const }),
  };
  return fallback
    ? { ...base, level: fallback, label: fallback.label, inheritId: fallback.id }
    : { ...base, level: FLOOR, label: FLOOR_LABEL, inheritId: null };
}

/**
 * Whether a ceiling admits an Auto grant: only one that is itself Auto, or one
 * that never asks (see {@link AUTO_MODE_ID} for why the declarations alone do
 * not decide it).
 */
function allowsAuto(ceiling: Ceiling): boolean {
  return (ceiling.exact && ceiling.callerMode === AUTO_MODE_ID) || ceiling.level.asks === 'never';
}

/** The level a start is granted, or why it is refused. */
type Grant =
  { ok: true; mode: PermissionModeDescriptor } | { ok: false; error: string; code: string };

/**
 * Whether a chat that never asks may start one at this mode: only one that
 * cannot ask either. "Never ask" refuses what Default would put to a person, so
 * a chat it starts may not put those same calls to a person instead (DOR-2838):
 * "Never ask" itself, or a mode that only reads and has nothing to ask about
 * (`isSilentReadOnly`, Codex's read-only sandbox).
 */
function cannotAsk(mode: PermissionModeDescriptor): boolean {
  return mode.id === NEVER_ASK_MODE_ID || isSilentReadOnly(mode);
}

/** What a refusal adds for an agent with no level set: where a person sets one. */
const NO_LEVEL_SET_HINT =
  ' This agent has no level set. A person can set one in Settings → Permissions → Files & commands.';

/** The refusal for a mode above the ceiling. */
function aboveRefusal(ceiling: Ceiling, mode: PermissionModeDescriptor): Grant {
  if (!ceiling.inChat) {
    return {
      ok: false,
      error:
        `Without a chat of your own, you can start a chat at ${ceiling.label} or lower, ` +
        `not ${mode.label}.${ceiling.noLevelSet ? NO_LEVEL_SET_HINT : ''}`,
      code: 'ABOVE_YOUR_LEVEL',
    };
  }
  // A person reads a held refusal too, so it names levels the way the app does
  // ("Ask first", "Full autonomy"), falling back to the runtime's label.
  const held = appName(ceiling.inheritId, ceiling.label);
  const asked = appName(mode.id, mode.label);
  const lower = `Ask for ${held} or lower.`;
  const error =
    ceiling.heldBy === 'marked'
      ? `This chat, or another chat of this agent, read messages from others, so it can ` +
        `start chats at ${held} at most, not ${asked}. ${lower} ` +
        `A person can start one at ${asked}.`
      : ceiling.heldBy === 'person-set'
        ? `This agent's level is ${held} (set by a person, or the default), so it cannot ` +
          `start a chat at ${asked}. ${lower}`
        : ceiling.heldBy === 'unknown-level'
          ? `DorkOS could not find this chat's level, so it counts as ${held} and cannot ` +
            `start a chat at ${asked}. ${lower} A person can set this chat's level again.`
          : `This chat runs at ${ceiling.label}, so it cannot start a chat at ` +
            `${mode.label}. Ask for ${ceiling.label} or lower.`;
  return { ok: false, error, code: 'ABOVE_YOUR_LEVEL' };
}

/** A mode as the app names it, or the runtime's label for a mode the app has no word for. */
function appName(id: string | null, label: string): string {
  if (id === null) return label;
  const word = chatModeWord(id);
  return word === id ? label : word;
}

/** The refusal for a chat that never asks naming a mode that can ask. */
function neverAsksRefusal(mode: PermissionModeDescriptor): Grant {
  return {
    ok: false,
    error:
      `This chat never asks, so it cannot start a chat at ${mode.label}, which can. ` +
      'Leave permissionMode out to start one that never asks too.',
    code: 'ABOVE_YOUR_LEVEL',
  };
}

/**
 * The mode an absent `permissionMode` inherits on the new chat's runtime: the caller's own id on
 * the same runtime; on another, the mode declared at the position {@link CROSS_RUNTIME_STOPS}
 * gives it, else the strictest mode that runtime declares, never Full.
 *
 * @param ceiling - The ceiling, whose `inheritId` is a mode of `ceiling.runtime`.
 * @param runtimeType - The runtime the new chat runs on.
 * @param values - That runtime's declared modes.
 */
function inheritedMode(
  ceiling: Ceiling,
  runtimeType: string,
  values: readonly PermissionModeDescriptor[]
): PermissionModeDescriptor | undefined {
  if (!ceiling.inheritId) return undefined;
  if (ceiling.runtime === runtimeType) return values.find((m) => m.id === ceiling.inheritId);
  const stop = CROSS_RUNTIME_STOPS[ceiling.runtime]?.[ceiling.inheritId];
  const mapped = stop ? resolveStopMode(stop, values) : undefined;
  return mapped ? values.find((m) => m.id === mapped) : strictestMode(values);
}

/** The strictest mode a runtime declares: the least reach, then the most asking. */
function strictestMode(
  values: readonly PermissionModeDescriptor[]
): PermissionModeDescriptor | undefined {
  return values.reduce<PermissionModeDescriptor | undefined>(
    (strictest, mode) => (!strictest || isNoLooserThan(strictest, mode) ? mode : strictest),
    undefined
  );
}

/**
 * The mode a start runs at, against the target runtime's declared modes: the one
 * asked for when it is not above the ceiling; with none asked for, the caller's
 * own (when the target declares it and it fits), else the target's default
 * (when it fits). Compared by declared asking and reach, never by id, so it holds
 * when the new chat runs on another runtime.
 */
function grantMode(
  runtimeRegistry: Registry,
  requested: string | undefined,
  ceiling: Ceiling,
  runtimeType: string
): Grant {
  const target = declaredModes(runtimeRegistry, runtimeType);
  const callerNeverAsks = ceiling.neverAsks;
  const fits = (mode: PermissionModeDescriptor) =>
    isNoLooserThan(ceiling.level, mode) &&
    (mode.id !== AUTO_MODE_ID || allowsAuto(ceiling)) &&
    (!callerNeverAsks || cannotAsk(mode));
  // "Never ask" is a person's choice. An agent may pass it on by starting a chat
  // from one (inheriting it, or naming it from inside one), never pick it.
  if (isPersonOnlyMode(requested) && !callerNeverAsks) {
    return {
      ok: false,
      error:
        'Only a person can set a chat to never ask. Leave permissionMode out, or name another mode.',
      code: 'PERSON_ONLY_MODE',
    };
  }
  if (requested !== undefined) {
    const mode = target.values.find((m) => m.id === requested);
    if (!mode) {
      return {
        ok: false,
        error: `The ${runtimeType} runtime has no permission mode called ${requested}. It supports: ${target.values.map((m) => m.id).join(', ')}.`,
        code: 'UNKNOWN_PERMISSION_MODE',
      };
    }
    if (fits(mode)) return { ok: true, mode };
    return callerNeverAsks ? neverAsksRefusal(mode) : aboveRefusal(ceiling, mode);
  }
  const own = inheritedMode(ceiling, runtimeType, target.values);
  if (own && fits(own)) return { ok: true, mode: own };
  const fallback = target.values.find((m) => m.id === target.default);
  if (fallback && fits(fallback)) return { ok: true, mode: fallback };
  if (callerNeverAsks) {
    return {
      ok: false,
      error: `The ${runtimeType} runtime has no mode that never asks, so this chat cannot start one there.`,
      code: 'NO_MODE_FITS',
    };
  }
  return {
    ok: false,
    error:
      `No permission mode of the ${runtimeType} runtime fits under ${ceiling.label} by default. ` +
      'Name a permissionMode at your level or lower.',
    code: 'NO_MODE_FITS',
  };
}

/**
 * A ceiling held to the new chat's runtime default as well, for a start whose
 * turn is marked (DOR-3107, the owner 2026-10-19 15:07, Security 15:10): the chat
 * it opens is born capped, as one a marked turn's chat message opens is, since
 * its first turn's ceiling alone would leave every later turn at the caller's
 * level. The stricter of the two: a caller already at or below the default
 * keeps its own level, and a caller set to never ask still starts only chats
 * that cannot ask.
 *
 * @param runtimeRegistry - The declared modes and stored settings of registered runtimes.
 * @param ceiling - The caller's own ceiling.
 * @param runtimeType - The runtime the new chat runs on.
 */
function cappedForMarkedStart(
  runtimeRegistry: Registry,
  ceiling: Ceiling,
  runtimeType: string
): Ceiling {
  const modes = declaredModes(runtimeRegistry, runtimeType);
  const fallback = modes.values.find((m) => m.id === modes.default);
  const level = fallback ?? FLOOR;
  if (isNoLooserThan(level, ceiling.level)) return ceiling;
  return {
    ...ceiling,
    level,
    label: fallback?.label ?? FLOOR_LABEL,
    inheritId: fallback?.id ?? null,
    exact: false,
    heldBy: 'marked',
  };
}

/**
 * A ceiling held to what a person set for the calling agent as well (DOR-3147,
 * Security's condition 1): an unmarked start never goes above it. The stricter
 * of the two, resolved on the new chat's runtime; a caller already at or below
 * it keeps its own level.
 *
 * @param runtimeRegistry - The declared modes and stored settings of registered runtimes.
 * @param ceiling - The caller's own ceiling.
 * @param stop - What a person set, else the configured default.
 * @param runtimeType - The runtime the new chat runs on.
 */
function cappedAtPersonSet(
  runtimeRegistry: Registry,
  ceiling: Ceiling,
  stop: PermissionStop,
  runtimeType: string
): Ceiling {
  const modes = declaredModes(runtimeRegistry, runtimeType);
  const id = resolveStopMode(stop, modes.values);
  const found = id ? modes.values.find((m) => m.id === id) : undefined;
  const level = found ?? FLOOR;
  if (isNoLooserThan(level, ceiling.level)) return ceiling;
  return {
    ...ceiling,
    level,
    label: found?.label ?? FLOOR_LABEL,
    inheritId: found?.id ?? null,
    exact: false,
    heldBy: 'person-set',
  };
}

/**
 * The ceiling a caller with no chat (the external `/mcp` server) is held to:
 * the agent the token names, at its own Files & commands stop (spec
 * `trusted-by-default-flip` §5.2). Only a registered agent reaches here: a plain
 * key, a per-user key or an unidentified caller is refused before it.
 *
 * @param chat - The calling chat, or null for a caller with none.
 * @param runtime - The runtime the new chat runs on, for its config section.
 * @param agentPath - The calling agent's folder.
 * @returns The agent's resolved stop, or `null` in a chat, whose own level is
 *   the ceiling.
 */
export async function chatlessCallerStop(
  chat: CallingChat | null,
  runtime: Pick<AgentRuntime, 'getCapabilities'>,
  agentPath: string | undefined
): Promise<PermissionStop | null> {
  if (chat) return null;
  return resolveUnattendedDefaultStop({
    configSection: runtime.getCapabilities().settings.configSection,
    agent: await readAgentExecutionDefaults(agentPath),
  });
}

/**
 * Everything `session_start` decides about the level, in one call: the ceiling,
 * the grant against the target runtime's declared modes, and the rule that Full
 * autonomy is granted unnamed only to a chat that is itself at Full (DOR-3147).
 * Nothing is written here; a refusal leaves nothing behind.
 *
 * Inherited Full (Security's scope, 2026-10-20) needs every one of: a chat whose
 * LIVE level is Full, an unmarked turn, a caller in a chat (only the in-session
 * resolver names one, for a registered agent), a person-set level that is known
 * and not below Full, and a call that raises no approval card. Anything else
 * keeps `NAME_FULL_AUTONOMY`.
 *
 * @param runtimeRegistry - The declared modes and stored settings of registered runtimes.
 * @param requested - The mode the tool was asked for, if any.
 * @param chat - The calling chat, or null for a caller with none.
 * @param runtimeType - The runtime the new chat runs on.
 * @param callerStop - With no chat, the calling agent's own resolved Files &
 *   commands stop (its own, then the runtime's, then the global one), which
 *   is its ceiling; `null` holds it to {@link FLOOR}. Ignored in a
 *   chat, whose own level is the ceiling.
 * @param marked - Whether the starting turn carries a mark: the new chat is
 *   then also held to its runtime's default ({@link cappedForMarkedStart}).
 * @param facts - What a person set and whether Full may pass on unnamed
 *   ({@link StartLevelFacts}). Absent, nothing passes Full on unnamed.
 */
export async function resolveStartPermission(
  runtimeRegistry: Registry,
  requested: string | undefined,
  chat: CallingChat | null,
  runtimeType: string,
  callerStop: PermissionStop | null = null,
  marked = false,
  facts?: StartLevelFacts
): Promise<
  { ok: true; permission: SessionStartPermission } | { ok: false; error: string; code: string }
> {
  const own = await ceilingOf(runtimeRegistry, chat, { stop: callerStop, runtimeType });
  const personSet = facts ? facts.personSetStop : 'unknown';
  const ceiling = marked
    ? cappedForMarkedStart(runtimeRegistry, own, runtimeType)
    : personSet !== 'unknown' && personSet !== null
      ? cappedAtPersonSet(runtimeRegistry, own, personSet, runtimeType)
      : own;
  const grant = grantMode(runtimeRegistry, requested, ceiling, runtimeType);
  if (!grant.ok) return grant;
  // Full autonomy is granted unnamed only to an unmarked chat that is itself at
  // Full right now (DOR-3147): making it name the level only pushed agents to
  // start their chats lower, where every room turn they woke asked again.
  // Anything else still has to ask for it by name, so the person approving a
  // card can see it: a caller with no chat, a marked turn, a level that was a
  // stored row or a fallback, an unknown person-set level, a held agent, or a
  // call that raises a card. A person-set cap makes the ceiling inexact too.
  const inheritsOwnFull =
    !marked &&
    ceiling.inChat &&
    ceiling.exact &&
    ceiling.live &&
    personSet !== 'unknown' &&
    facts?.fullUnnamedAllowed === true;
  if (requested === undefined && actsWithoutAsking(grant.mode) && !inheritsOwnFull) {
    return {
      ok: false,
      error:
        `A new chat at ${grant.mode.label} has to be asked for by name, so the person ` +
        `approving can see it. Pass permissionMode "${grant.mode.id}", or a lower mode.`,
      code: 'NAME_FULL_AUTONOMY',
    };
  }
  return {
    ok: true,
    permission: {
      mode: grant.mode.id,
      label: grant.mode.label,
      callerMode: ceiling.callerMode,
      sameAsCaller: ceiling.exact && isNoLooserThan(grant.mode, ceiling.level),
    },
  };
}
