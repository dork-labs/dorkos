/**
 * Resolve the permission that applies to one gated call (spec
 * `agent-permissions` D6): the action's declared area, the install's
 * `permissions` config, and the calling agent's own overrides, read FRESH on
 * every call.
 *
 * Each of the tier gate's two callers (`registry.invoke`,
 * `authorizeCapability`) calls {@link resolveCallPermission}
 * and hands the answer to `enforceCapabilityTier`, whose request type makes the
 * field required. That is what makes every surface gated by construction: a
 * caller that forgets does not compile.
 *
 * ## The manifest file, never the SQLite cache
 *
 * `.dork/agent.json` is the source of truth for an agent's `permissions` and the
 * `agents` table is not: `packages/mesh/src/agent-registry.ts` has no column for
 * the field and its row reader hands back nothing for every agent. Asking the
 * cache would therefore report every agent as inheriting the defaults, and would
 * keep doing so after a person set it differently, which is a switch that
 * appears to work and does not. Reading the file is not an optimization to
 * revisit; it is the only place the answer exists.
 *
 * ## Deliberately not cached
 *
 * One warm `readFile` plus a Zod parse per call, on actions that are occasional
 * by construction: nothing on the room-turn hot path declares an area. A stale
 * permission is a correctness failure and this read is cheap, so the trade is
 * not close. It also means a change takes effect on the very next call, with no
 * restart and no cache to invalidate.
 *
 * ## Failing closed
 *
 * A manifest that is present but cannot be read or parsed resolves to Blocked
 * and is marked `unreadable`, so the gate refuses without offering an approval:
 * a permission nobody can read is a permission that is not held. A missing
 * manifest is not a failure: the caller inherits the defaults.
 *
 * ## Unidentified callers, and the residual they leave (spec D11)
 *
 * A caller that presents no agent identity and is not a trusted one (an
 * external `/mcp` client with no token, `dorkos call` from a terminal without
 * `DORKOS_AGENT_TOKEN`) resolves against the install's DEFAULTS: agent layers
 * are skipped, Always allow is never offered, and `request_permission` is
 * refused. Identity is never what decides WHETHER to gate; it only picks whose
 * settings apply.
 *
 * That leaves one residual, stated here because a per-agent setting invites
 * the wrong reading: an agent set STRICTER than the defaults that strips its own
 * token (`env -u DORKOS_AGENT_TOKEN dorkos call …`, or a bare `curl`) arrives
 * here unidentified and gets the defaults. It is still gated (a Blocked default
 * still refuses, an Ask default still asks, and the card says an unidentified
 * caller asked) and still audited; what it is not is held to its own, stricter
 * setting.
 *
 * That is the same `local-trust` residual every per-agent setting carries (an
 * agent with a shell can reach the person's own HTTP routes too), and it has
 * the same remedy: turn login on, which makes every `/api/*` path demand a
 * credential the agent has no way to mint. (An agent that can edit files can
 * also edit its own `.dork/agent.json`, which login does not stop; the observer
 * records that as a change made outside DorkOS.) **A Blocked permission stops an
 * agent that plays by the rules; it is not a sandbox**, and no user-facing copy
 * may promise otherwise.
 *
 * @module services/core/capabilities/permission-enforcement
 */
import {
  setAgentArrivalReader,
  setAgentPermissionsReader,
} from '../agent-defaults/agent-execution-defaults.js';
import { isAlwaysAskingExtensionTool } from './extension-contribution.js';
import { fullPersonSettingRefusal } from './person-setting-refusal.js';
export { fullPersonSettingRefusal, FULL_PERSON_SETTING_REFUSAL } from './person-setting-refusal.js';
// The id a stored permission is keyed by, for a capability gated by an old one (C9a).
export { gateViewOf } from './declarations/gate-action.js';
import type { CapabilitySource } from '@dorkos/shared/capabilities';
import type { TeamWriteWhy } from '@dorkos/shared/approval-schemas';
import fs from 'node:fs/promises';
import path from 'node:path';

import { MANIFEST_DIR, MANIFEST_FILE } from '@dorkos/shared/manifest';
import { AgentManifestFileSchema } from '@dorkos/shared/mesh-schemas';
import {
  getPermissionArea,
  isFloorArea,
  resolvePermission,
  type AgentPermissions,
  type PermissionAreaId,
  type PermissionConfigInput,
  type ResolvedPermission,
} from '@dorkos/shared/permissions';

import {
  turnReadOutsideWords,
  keptGateHolds,
  wholeChatIsClean,
} from '../turn-power/outsider-turn.js';
import {
  choseFullAutonomy,
  recordMarkedFullAction,
  turnHasNobodyToAsk,
} from '../turn-power/full-autonomy.js';
import { liftsSavedAllow } from './approval-card/permission-lift.js';
export { neverTakesAllow } from './approval-card/permission-lift.js';
import {
  HELD_IN_A_MARKED_TURN,
  markedTurnAsksInArea,
  markedTurnCardArea,
  mayAskInMarkedTurn,
  mayReachOutside,
} from './marked-turn-holds.js';
import { connectorWriteAnswer, type ConnectorGateFacts } from '../prompts/should-ask.js';
export { connectorGateFacts } from '../prompts/connector-gate-facts.js';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import type { GatedAction } from './tier-enforcement.js';
import { logger } from '../../../lib/logger.js';
import type { KeyWrites } from '../../../lib/program-reach/key-writes.js';

/** A resolved permission, as the gate receives it. */
export interface CallPermission extends ResolvedPermission {
  /** Set when the agent's manifest could not be read: Blocked, and not approvable. */
  unreadable?: true;
  /**
   * Set when the call is one of the refusals every level keeps, and the chat is set to Full, so no
   * card may be shown (DOR-3417): Blocked, not approvable, and refused with this plain reason.
   */
  keeperRefusal?: string;
  /** Set when the call asks because its turn read words from outside the team (DOR-3969). */
  forOutsideWords?: true;
  /** With `forOutsideWords`, for a change to team work: which rule asked, for the card's words. */
  teamWriteWhy?: TeamWriteWhy;
  /**
   * Set with `forOutsideWords` when the mark is the only reason the call asks: unmarked, it would
   * have run. It says which kind of gate asked, as this call was decided: `kept`, one the Outside
   * text switch never lifts, or `switch`, one that follows it. For what the card may offer
   * (spec `fewer-asks` §8.4); no gate reads it.
   */
  markAlone?: 'kept' | 'switch';
}

/**
 * Whether a person can be asked to approve past this Blocked permission: not when the manifest
 * could not be read, the identity is switched off, or it is a refusal every level keeps in a chat
 * set to Full (DOR-3417), which asks nobody.
 *
 * @param permission - The permission the call resolved to, or `null` for none.
 */
export function approvableBlock(permission: CallPermission | null): boolean {
  return (
    permission?.state === 'blocked' &&
    !permission.unreadable &&
    permission.source !== 'inactive' &&
    permission.keeperRefusal === undefined
  );
}

/**
 * What a marked turn in a chat set to Full is told when it tries to loosen a permission, or to
 * change a setting only a person may change (DOR-3417).
 */
export const FULL_PERMISSION_REFUSAL =
  "An agent can't loosen a permission or change a setting only a person may change. Nobody was " +
  'asked. A person can change it in Settings.';

/** Where the gate reads the two halves of a permission from. */
export interface PermissionGateSources {
  /** The install's live `permissions` config section. */
  readConfig: () => PermissionConfigInput;
  /**
   * One agent's stored overrides, read fresh. Resolves `undefined` when the agent
   * has no manifest or no `permissions`; THROWS when a manifest is present and
   * cannot be read, which the gate turns into a Blocked refusal.
   */
  readAgentPermissions: (agentPath: string) => Promise<AgentPermissions | undefined>;
  /**
   * Every action an agent can reach, with its area and the MCP tool name it is
   * listed under, so the tool-list builders can hide a Blocked one. Read per
   * build; empty until boot wires the registry.
   */
  listActions: () => readonly PermissionListedAction[];
  /**
   * What a person set for one agent's Files & commands, by its folder: the
   * stop, `null` for nothing set, or `'unknown'` while the person-set record
   * cannot be trusted or the folder is no registered agent (DOR-3147). Absent
   * until boot wires it, which reads as `'unknown'`.
   */
  personSetFilesAndCommands?: (agentPath: string) => PermissionStop | null | 'unknown';
  /**
   * Whether the agent at this folder is still held as an arrival: its folder's
   * settings not yet screened, or the folder no registered agent. Absent until
   * boot wires it, which reads as held.
   */
  arrivalPending?: (agentPath: string) => boolean;
}

/** One agent-reachable action, as the tool-list builders read it. */
export interface PermissionListedAction {
  /** Capability id or hand-registered tool name. */
  id: string;
  /** The action's tier. */
  tier: GatedAction['tier'];
  /** Its area, or `null` for an action with no switch. */
  area: PermissionAreaId | null;
  /** The MCP tool name the action is listed under, when it has one. */
  toolName?: string;
  /** It runs someone else's code, so an area-level Allowed still asks. */
  consent?: GatedAction['consent'];
  /** It asks until a person sets Allowed on this exact action. */
  alwaysAsks?: true;
  /** It never takes Allowed: see {@link neverTakesAllow}. */
  neverAllowed?: true;
}

/**
 * What the gate reads before boot wires the live config: an install that never
 * chose a preset, which resolves as Trusted (ADR `261006-225605`). Boot wires
 * the live config before any route or session can reach the gate.
 */
const UNCHOSEN: PermissionConfigInput = { preset: null, defaults: { areas: {}, actions: {} } };

/**
 * Read an agent's `permissions` straight off its manifest file.
 *
 * `ENOENT`/`ENOTDIR` is "no manifest", which inherits. Everything else that is
 * not a clean parse throws, so the caller can fail closed: an unreadable file,
 * invalid JSON, or a manifest the schema refuses (an invalid state value
 * included, on purpose: a security control nobody can parse must be loud).
 *
 * @param agentPath - The agent's project directory.
 */
export async function readAgentPermissionsFromManifest(
  agentPath: string
): Promise<AgentPermissions | undefined> {
  const manifestPath = path.join(agentPath, MANIFEST_DIR, MANIFEST_FILE);
  let raw: string;
  try {
    raw = await fs.readFile(manifestPath, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw err;
  }
  const parsed = AgentManifestFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`manifest failed validation: ${JSON.stringify(parsed.error.issues)}`);
  }
  return parsed.data.permissions;
}

/** The sources used until boot wires the live config. */
const DEFAULT_SOURCES: PermissionGateSources = {
  readConfig: () => UNCHOSEN,
  // Until the gate is wired, no agent's own settings are read at all: the
  // wired reader is the one that narrows an arriving agent's unscreened folder
  // settings (review D1), and anything that runs before it (a turn started
  // early in boot) must not honour a folder as written. Every agent follows the
  // defaults meanwhile.
  readAgentPermissions: async () => undefined,
  listActions: () => [],
};

let sources: PermissionGateSources = DEFAULT_SOURCES;

// An agent's saved defaults carry its own Files & commands stop, read through
// this gate's reader and never off the manifest (`agent-execution-defaults.ts`,
// a port with no domain imports, so it is handed the reader here).
setAgentPermissionsReader((agentPath) => sources.readAgentPermissions(agentPath));
setAgentArrivalReader((agentPath) => sources.arrivalPending?.(agentPath) ?? true);

/**
 * Wire the gate to the live config (and, in tests, a manifest reader). Called
 * once at boot beside `initCapabilityTierGate`.
 *
 * Until it runs, the config reads as "no preset chosen" (Trusted), and no
 * agent's own settings are read.
 *
 * @param next - The sources to use; either half may be omitted to keep the default.
 */
export function initPermissionGate(next: Partial<PermissionGateSources>): void {
  sources = { ...DEFAULT_SOURCES, ...next };
}

/** Drop the wired sources. Test-only seam, mirroring `resetCapabilityTierGate`. */
export function resetPermissionGate(): void {
  sources = DEFAULT_SOURCES;
}

/**
 * The wired sources, for the tool-list builders that hide a Blocked action
 * (`tool-visibility.ts`). The gate itself never reads
 * through this: it resolves each call in {@link resolveCallPermission}.
 *
 * @returns The live sources.
 */
export function permissionGateSources(): PermissionGateSources {
  return sources;
}

/** A gated action, with the area it declares. */
export type PermissionGatedAction = Pick<
  GatedAction,
  'id' | 'tier' | 'areasForInput' | 'consent'
> & {
  /** Whether one call always asks a person, from its input (DOR-3107). */
  alwaysAsksForInput?: (input: unknown) => boolean;
  /** The action asks by default whatever its area says (`CapabilityDefinition.asksByDefault`). */
  asksByDefault?: true;
  /** Whether one call asks even when this action is Allowed, from its input. */
  asksWhenAllowedForInput?: (input: unknown) => boolean;
  /** An exact, state-checked directional control. */
  permissionDirectionForInput?: (input: unknown) => 'narrow' | 'widen' | undefined;
  /** The person-only settings one call raises, named (DOR-3426, `config_patch`). */
  personSettingsRaisedForInput?: (input: unknown) => readonly string[];
  /** The permission area, or `null` for an action that is always allowed on its tier. */
  area: PermissionAreaId | null;
  /**
   * Present on an action whose card shows the change it would make (DOR-2328):
   * it asks unless a person set this exact action to Allowed (`alwaysAsks`).
   */
  describeApprovalChange?: unknown;
  /**
   * Present on a tool a running extension contributed. A destructive one asks
   * the same way (`isAlwaysAskingExtensionTool`, DOR-2685).
   */
  source?: CapabilitySource;
};

/**
 * Actions no permission setting can make ask or block: the emergency stop
 * (spec `audit-trail` PR5). Pausing an agent, and lifting a pause, must work for
 * anyone at once under every preset, so neither is decided in any area, even if
 * a later edit gives one an area or a person writes an action-level entry for
 * it. The tier still decides: both are `act`, which is allowed, except for an
 * agent whose access was revoked (`enforceCapabilityTier`). Who may lift a
 * pause is the pause service's rule (never the paused agent itself).
 */
export const NEVER_ASKS_ACTIONS: ReadonlySet<string> = new Set(['agent.pause', 'agent.resume']);

/** How strict a state is: Blocked beats Ask beats Allowed. */
const STATE_RANK: Record<ResolvedPermission['state'], number> = {
  allowed: 0,
  ask: 1,
  blocked: 2,
};

/**
 * Every area one call is decided in: the action's own area first, then each
 * other area its input reaches (`areasForInput`, spec `agent-permissions` D6),
 * each named once. An input that cannot be read for its areas adds Permissions,
 * the strictest area DorkOS can name for any call.
 *
 * @param action - The gated action.
 * @param input - The parsed input, when the caller has it.
 * @returns The areas, own area first; empty for an action with no area.
 */
export function areasForCall(action: PermissionGatedAction, input: unknown): PermissionAreaId[] {
  const own = action.area ?? null;
  if (own === null) return [];
  if (!action.areasForInput || input === undefined) return [own];
  let reached: readonly PermissionAreaId[];
  try {
    reached = action.areasForInput(input);
  } catch (err) {
    logger.error('[capabilities] areasForInput threw; deciding the call in Permissions too', {
      capabilityId: action.id,
      err: err instanceof Error ? err.message : String(err),
    });
    reached = ['permissions'];
  }
  return [...new Set<PermissionAreaId>([own, ...reached])];
}

/** The areas a call reaching which could raise what agents may do (DOR-3037). */
const PERMISSION_RAISING_AREAS: ReadonlySet<PermissionAreaId> = new Set([
  'permissions',
  'safety',
  'reach',
]);

/**
 * Act-tier actions that hand out new power without reaching those areas: a
 * package (code that runs), a new agent, an MCP server switched on. The direct
 * routes for each already refuse the network; their cards do too (DOR-3037).
 */
export const POWER_GRANTING_ACTION_IDS: ReadonlySet<string> = new Set([
  'marketplace.install',
  'create_agent',
  'mcp.enable',
  // Arming a scheduled task, or setting how much it may do (DOR-3703).
  'tasks.set_mode',
  'tasks.approve',
]);

/**
 * Whether granting a call could raise what agents may do: it reaches the
 * Permissions, Safety limits or Reach & secrets areas, by its own area or by
 * what its input touches (`change_permission`, a settings patch to a trust
 * stop or a limit, an agent's boundaries), or it is one of
 * {@link POWER_GRANTING_ACTION_IDS}. Kept on its approval card, so a network
 * sign-in cannot grant it, even once.
 *
 * @param action - The gated action.
 * @param input - The call's parsed input.
 */
export function callRaisesPermissions(action: PermissionGatedAction, input: unknown): boolean {
  if (
    POWER_GRANTING_ACTION_IDS.has(action.id) ||
    action.permissionDirectionForInput?.(input) === 'widen'
  )
    return true;
  return areasForCall(action, input).some((area) => PERMISSION_RAISING_AREAS.has(area));
}

/**
 * The stricter of two resolved permissions: the higher state, and on a tie the
 * floor area, so the card a person sees is the one that never offers Always
 * allow when a floor area is in play.
 */
function stricter(a: ResolvedPermission, b: ResolvedPermission): ResolvedPermission {
  const rank = STATE_RANK[b.state] - STATE_RANK[a.state];
  if (rank !== 0) return rank > 0 ? b : a;
  return !isFloorArea(a.area) && isFloorArea(b.area) ? b : a;
}

/**
 * Resolve the permission for one call, reading the config and the calling
 * agent's manifest fresh.
 *
 * Returns `null` for an action with no area (the tier alone decides). With no
 * identity (an unidentified caller that is not a trusted one) the agent layers
 * are skipped and the defaults decide (spec D11). A revoked or expired identity
 * resolves Blocked. A manifest read that fails resolves Blocked and
 * `unreadable`, which the gate refuses without an approval.
 *
 * A call whose input reaches other areas is resolved in EVERY one of them and
 * decided by the strictest answer, so no area can be carried past its own
 * setting by what else the input touches. The action's own entries (an Always
 * allow on it, say) apply only in its own area; in the others the area-level
 * setting decides.
 *
 * @param request - The action, the calling identity, and the parsed input.
 * @returns The permission to hand the gate, or `null` when the action has no area.
 */
export async function resolveCallPermission(
  request: ConnectorGateFacts & {
    action: PermissionGatedAction;
    identity?: AgentIdentity;
    /** The parsed input, so an action whose input reaches other areas is decided on it. */
    input?: unknown;
    /** The calling session, when the surface verified one. */
    sessionId?: string;
    /**
     * The chat and agent a turn-bound runtime principal names, for a surface that verified the
     * principal but no session or identity (the connector loopback): its turn's marks count too.
     */
    principalTurn?: { sessionId: string; agentPath: string };
  }
): Promise<CallPermission | null> {
  const { action, identity, principalTurn } = request;
  // Read from the turn's own record, never from the model: the session's
  // latest turn, or for a caller with no session, any running turn of its agent.
  // The outside-words note counts as the mark does (DOR-4587): a room turn that
  // answered a mini app's post carries the note and no mark.
  const markedBy = (held: (sessionId: string | undefined, agentPath?: string) => boolean) =>
    held(request.sessionId, identity?.agentPath) ||
    (principalTurn !== undefined && held(principalTurn.sessionId, principalTurn.agentPath));
  // A send that reaches people outside the team, and a write in a turn nobody is watching, are
  // gates the Outside text switch never lifts (D9): a read it let through counts as marked for
  // them. Every other card follows the switch.
  const kept =
    request.outward !== false || turnHasNobodyToAsk(request.sessionId ?? principalTurn?.sessionId);
  const marked = markedBy(kept ? keptGateHolds : (s, a) => turnReadOutsideWords(s, a));
  const markAlone = kept ? 'kept' : 'switch';
  // A chat set to Full autonomy asks nobody anything (DOR-3394): its mark holds nothing here.
  // Only a named chat can say it is set to Full; a caller with none keeps the mark's holds.
  const full =
    choseFullAutonomy(request.sessionId) ||
    (principalTurn !== undefined && choseFullAutonomy(principalTurn.sessionId));
  const strangerTurn = marked && !full;
  const outwardAtFull = marked && full && mayReachOutside(action.id, request.outward);
  /**
   * One Activity line when a marked turn in a Full chat runs what a marked turn below Full is
   * asked about (a draft, a label or a standing change; a send still asks, DOR-3683): no card was
   * shown, so the line is the record.
   * Written as the gate lets the call through, since the gate cannot see its outcome; the
   * call's own audit line follows. A destructive call allowed unasked already gets its line
   * from the tier gate (`enforceCapabilityTier`).
   */
  const noteIfUnasked = (state: CallPermission['state'] | null): void => {
    if (!marked || !full || !HELD_IN_A_MARKED_TURN.has(action.id)) return;
    if (identity?.inactive === 'revoked' || (state !== null && state !== 'allowed')) return;
    const chat = request.sessionId ?? principalTurn?.sessionId;
    const title = (action as { title?: unknown }).title;
    recordMarkedFullAction({
      actionId: action.id,
      title: typeof title === 'string' ? title : action.id,
      ...(identity ? { agentPath: identity.agentPath } : {}),
      ...(identity?.displayName ? { agentName: identity.displayName } : {}),
      ...(chat ? { sessionId: chat } : {}),
    });
  };
  // The emergency stop is decided by its tier alone, whatever it declares.
  if (NEVER_ASKS_ACTIONS.has(action.id)) return null;
  // `undefined` too: a hand-built action from plain JS must not resolve an area it never named.
  const areas = areasForCall(action, request.input);
  // Keeper 1 at Full (DOR-3417): an input that always asks a person is a change to a level or a
  // standing grant (`change_permission` loosening any agent's settings, its own included). Below
  // Full it raises its card as before; a marked turn in a Full chat asks nobody, so it is refused
  // with a plain reason and one Activity line.
  /** The refusal every level keeps, at Full: no card, one Activity line (DOR-3417, DOR-3426). */
  const keeperRefused = (keeperRefusal: string): CallPermission => {
    const chat = request.sessionId ?? principalTurn?.sessionId;
    const title = (action as { title?: unknown }).title;
    recordMarkedFullAction({
      actionId: action.id,
      title: typeof title === 'string' ? title : action.id,
      refused: true,
      marked,
      ...(identity ? { agentPath: identity.agentPath } : {}),
      ...(identity?.displayName ? { agentName: identity.displayName } : {}),
      ...(chat ? { sessionId: chat } : {}),
    });
    return {
      area: action.area ?? 'permissions',
      state: 'blocked',
      source: 'always-asks',
      layer: 'floor',
      keeperRefusal,
    };
  };
  /** The Activity line for a call at Full that only turned a person's settings down (DOR-3426). */
  const noteFullTightening = (): void => {
    const chat = request.sessionId ?? principalTurn?.sessionId;
    const title = (action as { title?: unknown }).title;
    recordMarkedFullAction({
      actionId: action.id,
      title: typeof title === 'string' ? title : action.id,
      tightened: true,
      marked,
      ...(identity ? { agentPath: identity.agentPath } : {}),
      ...(identity?.displayName ? { agentName: identity.displayName } : {}),
      ...(chat ? { sessionId: chat } : {}),
    });
  };
  // An Allowed a person saved on this exact action runs it, only for our own agent in a clean chat.
  const callerChat = request.sessionId ?? principalTurn?.sessionId;
  const ownTurn =
    action.asksWhenAllowedForInput?.(request.input) !== true &&
    liftsSavedAllow(action, identity, callerChat);
  const olderWords = ownTurn && !marked && !wholeChatIsClean(callerChat, identity?.agentPath);
  const lifts = ownTurn && !marked && !olderWords;
  const asksPerson = action.alwaysAsksForInput?.(request.input) === true;
  // A person's setting (`config_patch` reaching past its own area) is decided below, so its
  // refusal names the setting (DOR-3426). Marked or not (DOR-3440): Full asks nobody. A call a
  // saved Allowed may still run is refused below, once that setting has been read.
  if (full && asksPerson && !lifts) {
    return keeperRefused(FULL_PERMISSION_REFUSAL);
  }
  if (areas.length === 0) {
    // An action with no area a marked turn still asks about (DOR-3390), filed under its area; at
    // Full, only one that reaches outside the team or can't be undone.
    const cardArea =
      strangerTurn || outwardAtFull ? markedTurnCardArea(action.id, request) : undefined;
    // A write back to the app the turn read (DOR-4794), or one an agent's yes covers (DOR-5645).
    const ask = cardArea && connectorWriteAnswer(request);
    if (cardArea !== undefined && ask !== 'allow') {
      return {
        area: cardArea,
        state: 'ask',
        source: 'always-asks',
        layer: 'floor',
        forOutsideWords: true,
        // Unmarked, the tier alone decides, and it lets an `act` call run.
        ...(action.tier === 'act' ? { markAlone } : {}),
      };
    }
    // No area: the tier decides, and an `act` call runs unasked (`execute_write`), with one line.
    if (action.tier === 'act' && cardArea === undefined) noteIfUnasked(null);
    return null;
  }
  // The strictest area DorkOS knows about, for the two refusals below.
  const refusalArea = areas.find(isFloorArea) ?? areas[0]!;

  let config: PermissionConfigInput;
  try {
    config = sources.readConfig();
  } catch (err) {
    logger.error('[capabilities] permission config could not be read; refusing the call', {
      capabilityId: action.id,
      err: err instanceof Error ? err.message : String(err),
    });
    return {
      area: refusalArea,
      state: 'blocked',
      source: 'default-area',
      layer: 'default',
      unreadable: true,
    };
  }

  // The Full preset asks nobody either (`full` above is a chat set to Full).
  if (config.preset === 'full' && asksPerson && !lifts) {
    return keeperRefused(FULL_PERMISSION_REFUSAL);
  }
  // DOR-3426: a setting only a person may change (an area past the action's own, `config_patch`
  // reaching `OPERATOR_ONLY_STAKES`) is refused at Full in EVERY turn, marked or not: the chat set
  // to Full, or the Full preset. Full asks nobody, and a person's setting is a keeper, so a card
  // there broke both rules. Below Full it still cards, and a person can approve it.
  // Tightening stays free (DOR-3421's direction rule): a call that only turns those settings down
  // runs, in its own area, with one Activity line. One that names no raises it cannot read for
  // them counts as a raise.
  if (areas.length > 1 && (full || config.preset === 'full')) {
    let raised: readonly string[] | undefined;
    try {
      raised = action.personSettingsRaisedForInput?.(request.input);
    } catch {
      raised = undefined;
    }
    if (raised === undefined || raised.length > 0) {
      return keeperRefused(fullPersonSettingRefusal(raised ?? []));
    }
    if (identity?.inactive !== 'revoked') noteFullTightening();
    return { area: areas[0]!, state: 'allowed', source: 'floor', layer: 'floor' };
  }

  let agent: AgentPermissions | undefined;
  if (identity && !identity.inactive) {
    try {
      agent = await sources.readAgentPermissions(identity.agentPath);
    } catch (err) {
      logger.error('[capabilities] agent permissions could not be read; refusing the call', {
        capabilityId: action.id,
        agentPath: identity.agentPath,
        err: err instanceof Error ? err.message : String(err),
      });
      return {
        area: refusalArea,
        state: 'blocked',
        source: 'agent-area',
        layer: 'agent',
        unreadable: true,
      };
    }
  }

  // Held in a marked turn, or for these arguments (a merge into a room with a guest).
  const heldWhenMarked = markedTurnAsksInArea(action.id, request, { strangerTurn, outwardAtFull });
  const decide = (stranger: boolean, held: boolean, lift: boolean): CallPermission => {
    const [own, ...reached] = areas.map((area, index) =>
      resolvePermission({
        area,
        // The action's own entries belong to its own area only.
        ...(index === 0 ? { actionId: action.id } : {}),
        // An area the input reaches beyond the action's own is a setting only a
        // person may change (`areasForInput`, used by `config_patch`), so it always
        // asks, whatever the preset: Trusted allows Permissions for our agents'
        // own changes, never for a person's settings.
        ...((index === 0 &&
          (action.permissionDirectionForInput?.(request.input) === 'widen' ||
            (action.describeApprovalChange &&
              action.permissionDirectionForInput?.(request.input) !== 'narrow') ||
            isAlwaysAskingExtensionTool(action) ||
            action.asksByDefault === true ||
            asksPerson ||
            held)) ||
        index > 0
          ? { alwaysAsks: true }
          : {}),
        ...(lift && index === 0 ? { liftsAlwaysAsks: true } : {}),
        tier: action.tier,
        ...(action.consent ? { consent: action.consent } : {}),
        // No identity: the defaults decide (spec D11), but a destructive action
        // or a change to permissions still asks, because trust by default is for
        // our own agents. A turn that read a stranger's words is held the same
        // way: trust never extends to strangers.
        ...(identity ? {} : { unidentified: true }),
        ...(stranger ? { strangerTurn: true } : {}),
        config,
        ...(agent ? { agent } : {}),
        ...(identity?.inactive ? { inactive: true } : {}),
      })
    );
    return reached.reduce(stricter, own!);
  };
  const resolved = decide(strangerTurn, heldWhenMarked, lifts);
  if (asksPerson && (full || config.preset === 'full') && resolved.state !== 'allowed') {
    return keeperRefused(FULL_PERMISSION_REFUSAL);
  }
  // The mark asked: it holds this action, or, with the turn unmarked, the call would have run (a
  // destructive action the settings allow).
  const runsUnmarked =
    resolved.state === 'ask' && decide(false, false, ownTurn).state === 'allowed';
  if (resolved.state === 'ask' && (heldWhenMarked || ((marked || olderWords) && runsUnmarked))) {
    resolved.forOutsideWords = true;
    if (runsUnmarked && marked) resolved.markAlone = markAlone;
  }
  if (resolved.state === 'ask' && action.permissionDirectionForInput?.(request.input) === 'narrow')
    resolved.state = 'allowed';
  noteIfUnasked(resolved.state);
  return resolved;
}

/**
 * The name of the tool an agent asks past Blocked with, as the model is told to
 * look for it: "the tool ending in `request_permission`". Every runtime prefixes
 * its MCP tools differently, so the sentence names the suffix, which is the one
 * part every surface shares.
 */
export const REQUEST_PERMISSION_TOOL = 'request_permission';

/**
 * The name an area goes by in a sentence an agent reads, e.g. "Rooms".
 *
 * @param area - The area.
 */
export function permissionAreaLabel(area: PermissionAreaId): string {
  return getPermissionArea(area)?.label ?? area;
}

/**
 * The sentence a refused agent reads for a Blocked permission (spec
 * `agent-permissions` D8). A direct call never raises a card; the sentence says
 * how to ask on purpose instead. The two endings nobody can ask past (settings
 * nobody could read, an identity that was turned off) say so and name no tool,
 * and travel with `approvable: false`.
 *
 * @param permission - The resolved Blocked permission.
 */
export function blockedPermissionMessage(permission: CallPermission): string {
  if (permission.keeperRefusal !== undefined) return permission.keeperRefusal;
  if (permission.unreadable) {
    return (
      "DorkOS could not read this agent's permissions, so it refused the call. " +
      "Ask the person to check this agent's settings."
    );
  }
  if (permission.source === 'inactive') {
    return "This agent's access was turned off or ran out, so it cannot do this. Ask the person.";
  }
  return (
    `${permissionAreaLabel(permission.area)} is blocked for this agent. You can ask the person ` +
    `with the tool ending in \`${REQUEST_PERMISSION_TOOL}\`: name the action, pass the exact ` +
    'arguments, and say why.'
  );
}

/**
 * Whether a call to this action can be held behind an approval card, which is
 * what decides whether its tool advertises the `approvalToken` retry argument.
 *
 * A destructive action always can. An `act` action can when it has an area,
 * because the person may set that area to Ask. So can one a marked turn is held
 * on, with or without an area. An `observe` action never asks on its own, but a
 * live preflight can require approval, even on a read. The request tool
 * (`forwardsApproval`) always can: it raises the card of whatever action it asks
 * for, and a retry presents that card's token. A program's key can be asked about
 * by its level too, area or none (`heldPermission`).
 *
 * @param action - The action's id, tier, area and live approval hooks.
 * @param keyWrites - The rule of the program's key that is calling, when one is.
 */
export function canRaiseApproval(
  action: {
    id: string;
    tier: GatedAction['tier'];
    area?: PermissionAreaId | null;
    forwardsApproval?: boolean;
    preflight?: (...args: never[]) => unknown;
  },
  keyWrites?: Pick<KeyWrites, 'mayAsk'>
): boolean {
  if (keyWrites?.mayAsk(action.id, action.tier)) return true;
  // The request tool raises another action's card, so it carries the token that answers it.
  if (action.forwardsApproval === true || action.preflight) return true;
  if (action.tier === 'destructive' || mayAskInMarkedTurn(action.id)) return true;
  return action.tier === 'act' && action.area !== undefined && action.area !== null;
}
