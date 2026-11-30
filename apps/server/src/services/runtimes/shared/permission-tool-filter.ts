/**
 * What a Blocked permission does to an agent's tool list (spec
 * `agent-permissions` D15): the action is left out of the list, and one line per
 * Blocked area tells the agent the area exists and how to get it.
 *
 * Shared by every tool-list builder — claude-code's in-session server, the
 * Codex/OpenCode runtime listener, and the external `/mcp` server — so the three
 * cannot disagree about what an agent sees. It resolves with the SAME
 * `resolvePermission` the gate runs, over the same sources, so a hidden tool is
 * exactly a tool the gate would refuse.
 *
 * The member filter (spec `member-checks` §7.4) is a second leg over the same
 * actions: a tool the caller's level refuses is hidden too, though not listed as a
 * Blocked area, since no request lifts a level. It is a required argument, so a
 * builder that forgets it does not compile; where the member gate does not run, the
 * filter itself says so.
 *
 * Hiding is a courtesy to the agent, never the enforcement: the gate resolves on
 * every call. A change takes effect the next time a list is built (the next
 * turn); a call made before then is still refused or asked about correctly.
 * That holds for a warm Claude Code process too: a hidden or revealed tool
 * moves the `dorkos` server's tool-surface digest, and the `toolSurface` launch
 * pin relaunches the process before its next turn (DOR-2685,
 * `claude-code/sessions/launch-fingerprint.ts`) — unless the process is still
 * running background work. Then the turn keeps the old list until that work
 * ends, the process ends, or, when the only work is background shells, the
 * four-hour ceiling passes (`persistent-dispatch.ts`, DOR-2065). Blocked calls
 * are refused by the gate meanwhile. Codex and OpenCode build their list per
 * request, so they need nothing extra.
 *
 * @module services/runtimes/shared/permission-tool-filter
 */
import {
  resolvePermission,
  type AgentPermissions,
  type PermissionAreaId,
} from '@dorkos/shared/permissions';

import {
  capabilityListFilter,
  listShows,
  permissionAreaLabel,
  permissionGateSources,
  REQUEST_PERMISSION_TOOL,
  type CapabilityCallerFacts,
  type MemberListFilter,
  type PermissionListedAction,
} from '../../core/capabilities/index.js';

/** The tools one agent should not be shown, and the areas that hid them. */
export interface ToolVisibility {
  /** MCP tool names to leave out of the list. */
  hiddenToolNames: ReadonlySet<string>;
  /**
   * Areas that resolve to Blocked as a whole and actually hide at least one of
   * their actions. An area whose every action is let through by an action-level
   * entry (Unchanged keeps the boundaries tool asking inside a blocked Safety
   * limits) gets no line: telling an agent an area is blocked while every tool
   * in it is listed would be false.
   */
  blockedAreas: readonly PermissionAreaId[];
}

/**
 * The tools the caller's level refuses (member-checks §7.4): every listed action,
 * with an area or not, that the member filter does not show.
 */
function memberHidden(
  actions: readonly PermissionListedAction[],
  member: MemberListFilter
): string[] {
  return actions
    .filter((action) => action.toolName && !listShows(member, action))
    .map((action) => action.toolName!);
}

/** What Blocked hides: its tool names and its areas; nothing when no config can be read. */
function blockedLeg(
  agent: AgentPermissions | undefined,
  options: { inactive?: boolean },
  actions: readonly PermissionListedAction[]
): ToolVisibility {
  let config;
  try {
    config = permissionGateSources().readConfig();
  } catch {
    // A config nobody can read hides nothing: the gate refuses every call in
    // that state anyway, and an empty list would only hide the refusal's reason.
    return { hiddenToolNames: new Set(), blockedAreas: [] };
  }
  const hidden = new Set<string>();
  const areasWithBlockedMembers = new Set<PermissionAreaId>();
  for (const action of actions) {
    if (action.area === null) continue;
    const resolved = resolvePermission({
      area: action.area,
      actionId: action.id,
      tier: action.tier,
      config,
      ...(agent ? { agent } : {}),
      ...(options.inactive ? { inactive: true } : {}),
    });
    if (resolved.state !== 'blocked') continue;
    areasWithBlockedMembers.add(action.area);
    if (action.toolName) hidden.add(action.toolName);
  }
  const blockedAreas = [...areasWithBlockedMembers].filter(
    (area) =>
      resolvePermission({
        area,
        // The empty id no action entry names: the area's own answer.
        actionId: '',
        tier: 'act',
        config,
        ...(agent ? { agent } : {}),
        ...(options.inactive ? { inactive: true } : {}),
      }).state === 'blocked'
  );
  return { hiddenToolNames: hidden, blockedAreas };
}

/**
 * Resolve which tools an agent should not see: what Blocked hides, and what the
 * caller's level refuses.
 *
 * @param agent - The agent's stored overrides; `undefined` for an agent with
 *   none, or for a caller that is not an agent (the defaults decide).
 * @param options - `inactive` for a revoked or expired identity (everything
 *   with an area is Blocked).
 * @param member - The caller's member filter, built for this one list.
 * @returns The hidden tool names and the Blocked areas.
 */
export function resolveToolVisibility(
  agent: AgentPermissions | undefined,
  options: { inactive?: boolean },
  member: MemberListFilter
): ToolVisibility {
  const actions = permissionGateSources().listActions();
  const blocked = blockedLeg(agent, options, actions);
  return {
    hiddenToolNames: new Set([...memberHidden(actions, member), ...blocked.hiddenToolNames]),
    blockedAreas: blocked.blockedAreas,
  };
}

/**
 * An agent's stored overrides, read fresh off its manifest the way the gate does:
 * `undefined` for no agent or none stored, `'unreadable'` for a manifest that
 * cannot be read.
 */
async function readAgent(
  agentPath: string | undefined
): Promise<AgentPermissions | undefined | 'unreadable'> {
  if (!agentPath) return undefined;
  try {
    return await permissionGateSources().readAgentPermissions(agentPath);
  } catch {
    return 'unreadable';
  }
}

/**
 * {@link resolveToolVisibility} for an agent named by its project directory, and
 * for the caller its calls carry.
 *
 * A manifest that cannot be read hides nothing by permission: the gate refuses
 * every call with an area in that state, with a sentence saying why, which is more
 * useful to the agent than a list that silently lost its tools. The member leg
 * still hides what the caller's level refuses.
 *
 * @param agentPath - The agent's directory, or `undefined` for a caller that is
 *   not an agent (the defaults decide).
 * @param options - `inactive` for a revoked or expired identity.
 * @param caller - The facts this builder's tool calls carry, so a list and a call
 *   from one caller name the same member.
 */
export async function resolveToolVisibilityFor(
  agentPath: string | undefined,
  options: { inactive?: boolean },
  caller: CapabilityCallerFacts
): Promise<ToolVisibility> {
  const member = capabilityListFilter(caller);
  const agent = await readAgent(agentPath);
  if (agent !== 'unreadable') return resolveToolVisibility(agent, options, member);
  return {
    hiddenToolNames: new Set(memberHidden(permissionGateSources().listActions(), member)),
    blockedAreas: [],
  };
}

/**
 * The Blocked areas alone, for the context lines of a turn whose tool list another
 * builder makes (the runtime listener's). Builds no list, so it takes no member
 * filter: a level hides tools but names no area.
 *
 * @param agentPath - The agent's directory, or `undefined` for a caller that is
 *   not an agent.
 * @param options - `inactive` for a revoked or expired identity.
 */
export async function resolveBlockedAreasFor(
  agentPath: string | undefined,
  options: { inactive?: boolean } = {}
): Promise<readonly PermissionAreaId[]> {
  const agent = await readAgent(agentPath);
  if (agent === 'unreadable') return [];
  return blockedLeg(agent, options, permissionGateSources().listActions()).blockedAreas;
}

/**
 * The context lines for the Blocked areas, one per area, or `''` when nothing
 * is blocked. Each names the tool the agent asks past Blocked with (spec
 * `agent-permissions` D15), so a hidden area is one the agent knows exists and
 * knows how to ask for.
 *
 * @param blockedAreas - From {@link resolveToolVisibility}.
 */
export function renderBlockedAreaLines(blockedAreas: readonly PermissionAreaId[]): string {
  return blockedAreas
    .map(
      (area) =>
        `${permissionAreaLabel(area)} is blocked for you. If you need it, ask with the tool ` +
        `ending in \`${REQUEST_PERMISSION_TOOL}\`, and say why.`
    )
    .join('\n');
}
