/** Shared checks before an ordinary or deferred spin-off can reserve work. */
import type { StartServices } from './start-services.js';
import type { RuntimeAccount } from '../../../core/usage/runtime-accounts.js';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  IMPLICIT_ACCOUNT_ID,
  LEDGER_RUNTIMES,
  type LedgerRuntime,
} from '@dorkos/shared/account-usage';
import { validateBoundaryOrDorkHome } from '../../../../lib/boundary.js';
import { resolveRuntimeTypeForNewSession } from '../../../session/launch/launch-session.js';
import {
  chatlessCallerStop,
  resolveStartPermission,
  UNKNOWN_RUNTIME,
  type CallingChat,
} from './session-start-permission.js';
import { outsiderStartCeiling, startLevelFacts } from './facts.js';
import type { SessionStartArgs } from './input.js';
import { launchPlaceRefusal } from '../../../session/launch/launch-caller.js';
import { ceilingHoldsForOutsider } from '@dorkos/shared/permission-semantics';
import { jsonContent, type AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import type { ApprovedPreparedStart } from './prepared-start-owner.js';

type StartDeps = Pick<AgentToolDeps, 'meshCore' | 'activityService' | 'taskStore'>;

/** Server-only timing change for one registry-authorized, chatless start. */
type Preparation = {
  byPerson: boolean;
  accept(approved: ApprovedPreparedStart, agentId: string): string | undefined;
};

/** The refusal for a caller that is not a registered agent. */
const UNKNOWN_CALLER_MESSAGE =
  'Only a registered agent can start a session, and DorkOS could not tell which agent is asking.';

/**
 * Who is calling, resolved at CALL time: the home of the agent making the call.
 * In session, the session's identity anchor; on the external `/mcp` server, the
 * agent the request's token names. `undefined` when neither names one.
 *
 * Chat fields come only from server-bound state.
 *
 * - `sessionId` is who the new chat says started it.
 * - `permissionMode` is its live ceiling. Claude Code can fall back to its stored row.
 * - `runtime` gives the mode its meaning.
 * - `neverAsks` is whether that chat is SET to "Never ask", which a stricter
 *   ceiling can hide from its live mode.
 *
 * Native callers must retain the same current turn and mode until handover.
 * The external server and operators without a chat keep the agent's own stop.
 */
export type SessionStartCallerResolver = () =>
  | {
      agentPath?: string;
      sessionId?: string;
      /** The chat the agent's token names, for a call that names no chat of its own. */
      tokenChat?: string;
      permissionMode?: string;
      runtime?: string;
      neverAsks?: boolean;
      chosenFull?: boolean;
      /** Confirm the pinned turn still owns this decision just before effects. */
      assertCurrent?: () => Promise<void>;
      /** Whether the gate decided the call on a permission other than Allowed (its own view). */
      raisedCard?: boolean;
      preparation?: Preparation;
      /** DorkOS starts this chat with nobody there: the work queue (DOR-3703, MUST-G). */
      unattended?: boolean;
      /** Durable queued-work bound, never read from tool arguments. */
      permissionCeiling?: import('@dorkos/shared/agent-runtime').TurnPermissionLevel;
    }
  | undefined;

/** Return the handler's usual structured refusal without starting work. */
export function refuse(error: string, code: string) {
  return jsonContent({ error, code }, true);
}

function isLedgerRuntime(runtime: string): runtime is LedgerRuntime {
  return (LEDGER_RUNTIMES as readonly string[]).includes(runtime);
}

/**
 * The account a `session_start` call names, on a runtime that has accounts.
 * `default` resolves to its alias row when it has one.
 */
function findAccount(services: StartServices, runtime: string, id: string): RuntimeAccount | null {
  const store = services.getAccountUsageStore();
  if (!store || !isLedgerRuntime(runtime)) return null;
  return services.resolveAccountRef(store.listAccounts(runtime), runtime, id);
}

/** A registered agent, as Mesh lists it. */
interface CallerAgent {
  /** The Mesh id. */
  id: string;
  agentPath: string;
  label: string;
  name: string;
  displayName?: string;
}

/** The calling agent, when it is one Mesh has registered, and the chat it calls from. */
function callerOf(
  deps: Pick<AgentToolDeps, 'meshCore'>,
  resolveCaller: SessionStartCallerResolver | undefined
):
  | (CallerAgent & {
      chat: CallingChat | null;
      tokenChat?: string;
      assertCurrent?: () => Promise<void>;
      raisedCard?: boolean;
      preparation?: Preparation;
      unattended: boolean;
      permissionCeiling?: import('@dorkos/shared/agent-runtime').TurnPermissionLevel;
    })
  | null {
  const resolved = resolveCaller?.();
  const agentPath = resolved?.agentPath;
  if (!agentPath) return null;
  const agent = deps.meshCore?.listWithPaths().find((a) => a.projectPath === agentPath);
  if (!agent) return null;
  // Any one of the three marks a call from inside a chat: only the in-session
  // resolver can name them, and the external server names none.
  const inChat =
    resolved.sessionId !== undefined ||
    resolved.permissionMode !== undefined ||
    resolved.runtime !== undefined;
  return {
    id: agent.id,
    agentPath,
    label: agent.displayName ?? agent.name,
    name: agent.name,
    ...(agent.displayName ? { displayName: agent.displayName } : {}),
    ...(resolved.raisedCard !== undefined ? { raisedCard: resolved.raisedCard } : {}),
    ...(resolved.tokenChat ? { tokenChat: resolved.tokenChat } : {}),
    preparation: resolved.preparation,
    unattended: resolved.unattended === true,
    assertCurrent: resolved.assertCurrent,
    permissionCeiling: resolved.permissionCeiling,
    chat: inChat
      ? {
          sessionId: resolved.sessionId ?? null,
          permissionMode: resolved.permissionMode ?? null,
          // A chat whose runtime is unknown declares no modes, so it is held to the floor.
          runtime: resolved.runtime ?? UNKNOWN_RUNTIME,
          ...(resolved.neverAsks ? { neverAsks: true } : {}),
          ...(resolved.chosenFull ? { chosenFull: true } : {}),
        }
      : null,
  };
}

/**
 * Why an agent with no chat may not start one at the level it asks for, or `null`. Asked before
 * the permission gate, so no card asks a person to allow a start {@link checkedStart} would refuse
 * anyway. Only the level is answered here: anything else wrong with the call is left to
 * {@link checkedStart}, which also asks this again.
 *
 * @param services - The live services supplied by startup.
 * @param deps - Shared MCP tool dependencies.
 * @param args - The call's arguments.
 * @param agentPath - The verified calling agent's folder.
 */
export async function chatlessStartRefusal(
  services: StartServices,
  deps: Pick<StartDeps, 'meshCore'>,
  args: SessionStartArgs,
  agentPath: string
): Promise<{ error: string; code: string } | null> {
  const caller = callerOf(deps, () => ({ agentPath }));
  if (!caller || !path.isAbsolute(args.cwd)) return null;
  let cwd: string;
  try {
    cwd = await validateBoundaryOrDorkHome(args.cwd);
  } catch {
    return null;
  }
  const runtimeType = await resolveRuntimeTypeForNewSession({
    runtimeHint: args.runtime,
    agentPath,
    cwd,
  });
  if (!services.runtimeRegistry.has(runtimeType)) return null;
  const runtime = services.runtimeRegistry.get(runtimeType);
  const level = await resolveStartPermission(
    services.runtimeRegistry,
    args.permissionMode,
    null,
    runtimeType,
    await chatlessCallerStop(null, runtime, agentPath),
    false,
    await startLevelFacts(services, caller, runtime, args)
  );
  if (level.ok || level.code !== 'ABOVE_YOUR_LEVEL') return null;
  return { error: level.error, code: level.code };
}

/** Read the ordinary launch decision without reserving a slot or sending input. */
export async function checkedStart(
  services: StartServices,
  deps: StartDeps,
  args: SessionStartArgs,
  resolveCaller?: SessionStartCallerResolver,
  checkAccount: StartServices['checkAccountLaunch'] = services.checkAccountLaunch,
  releaseId?: string
) {
  const caller = callerOf(deps, resolveCaller);
  if (!caller) return refuse(UNKNOWN_CALLER_MESSAGE, 'UNKNOWN_CALLER');

  if (!path.isAbsolute(args.cwd)) {
    return refuse(`The cwd must be an absolute path: ${args.cwd}`, 'INVALID_CWD');
  }
  let cwd: string;
  try {
    // The session-cwd check the session routes use: the boundary, plus the
    // agents folder under the data directory, where DorkBot lives.
    cwd = await validateBoundaryOrDorkHome(args.cwd);
  } catch (err) {
    return refuse(err instanceof Error ? err.message : String(err), 'OUTSIDE_BOUNDARY');
  }
  // The launch service refuses this too, but only after the settings write
  // below; asked here, a refused launch leaves nothing behind.
  if (services.isInsideRoomsDir(cwd)) {
    return refuse(
      `This session would run inside a room's files ("${cwd}"), which is never where an ` +
        `agent works. Start it in the agent's own folder instead.`,
      'DESK_NOT_OWN'
    );
  }

  // The one place rule `POST /api/sessions/:id/messages` asks too (DOR-3644).
  const launcher = { kind: 'agent', agentPath: caller.agentPath } as const;
  const place = launchPlaceRefusal(deps.meshCore, launcher, {
    cwd,
    ...(args.agentPath !== undefined ? { agentPath: args.agentPath } : {}),
  });
  if (place) return refuse(place.message, place.code);
  const agentPath = caller.agentPath;

  const runtimeType = await resolveRuntimeTypeForNewSession({
    runtimeHint: args.runtime,
    agentPath,
    cwd,
  });
  if (!services.runtimeRegistry.has(runtimeType)) {
    return refuse(`Unknown runtime: ${runtimeType}`, 'UNKNOWN_RUNTIME');
  }
  const runtime = services.runtimeRegistry.get(runtimeType);
  // A delayed turn cannot inherit a model or select a ledger account later.
  // OpenCode needs a provider/model selector to send any explicit model at all.
  if (
    (caller.preparation || releaseId) &&
    (runtime.getCapabilities().supportsAccounts !== false ||
      !args.model?.trim() ||
      (runtimeType === 'opencode' && !/^[^/]+\/.+$/.test(args.model)))
  ) {
    return refuse('This chat needs a fixed model and account.', 'PREPARATION_UNAVAILABLE');
  }

  let account: RuntimeAccount | null = null;
  if (args.account !== undefined) {
    if (!runtime.getCapabilities().supportsAccounts) {
      // `default` on a runtime without accounts is what it would get anyway.
      if (args.account !== IMPLICIT_ACCOUNT_ID) {
        return refuse(
          `The ${runtimeType} runtime has no accounts to choose from. Leave out account, or use default.`,
          'ACCOUNT_NOT_SUPPORTED'
        );
      }
    } else {
      account = findAccount(services, runtimeType, args.account);
      if (!account) {
        return refuse(
          `No Claude account with id ${args.account} is registered.`,
          'UNKNOWN_ACCOUNT'
        );
      }
      const decision = await checkAccount({
        accountId: account.id,
        cwd,
        runtime: runtimeType,
        caller: 'agent',
      });
      if (!decision.allowed) return refuse(decision.reason, 'ACCOUNT_REFUSED');
    }
  }

  // The level it is granted: the calling chat's own or lower, never higher (spec
  // `inherited-start-permission`). The ceiling is read here, at the moment of
  // the call, from server-bound state; nothing in `args` can raise it.
  // With no chat (the external `/mcp` server) it is the agent's own stop.
  // A starting turn held for a stranger opens a chat born capped (DOR-3107). One that only
  // carries an outsider's words on opens it at no more than its own level, marked (DOR-3390).
  // A chat SET to Full carries the mark on and nothing else (DOR-3394): its spin-off starts
  // at the level asked for, or its own, exactly as an unmarked Full chat's would.
  const markedCeiling = outsiderStartCeiling(services, caller);
  const callerStop = await chatlessCallerStop(caller.chat, runtime, agentPath);
  const facts = await startLevelFacts(services, caller, runtime, args);
  const cappedForOutsider =
    markedCeiling.permissionCeiling !== undefined &&
    ceilingHoldsForOutsider(markedCeiling.permissionCeiling);
  const readLevel = (wanted: string | undefined) =>
    resolveStartPermission(
      services.runtimeRegistry,
      wanted,
      caller.chat,
      runtimeType,
      callerStop,
      cappedForOutsider,
      facts
    );
  let level = await readLevel(args.permissionMode);
  if (releaseId && !level.ok && level.code === 'ABOVE_YOUR_LEVEL')
    level = await readLevel(undefined);
  if (!level.ok) {
    // Above the level a stranger's hold capped it at: refused for the mark, on the record (§5.3).
    if (cappedForOutsider && level.code === 'ABOVE_YOUR_LEVEL') {
      const turn = { sessionId: caller.chat?.sessionId, agentPath };
      services.recordMarkRefused?.(turn, 'session_start', 'spin-off-level');
    }
    return refuse(level.error, level.code);
  }
  const permission = level.permission;

  const sessionId = releaseId ?? crypto.randomUUID();
  // A session that will run on DorkOS credits names a model credits serve
  // (DOR-2636), the same rule the session picker applies. Asked before the
  // settings write, so a refused start leaves nothing behind.
  if (args.model !== undefined) {
    const onCredits = await services.sessionRunsOnCredits(runtime, sessionId, {
      accountHint: account?.id,
      cwd,
    });
    const refusal = onCredits
      ? await services.creditsModelRefusal(runtime, args.model, sessionId)
      : null;
    if (refusal) return refuse(refusal, 'UNSUPPORTED_MODEL');
  }

  const settings = {
    ...(args.model !== undefined ? { model: args.model } : {}),
    ...(args.effort !== undefined ? { effort: args.effort } : {}),
    permissionMode: permission.mode,
  };
  return {
    caller,
    launcher,
    cwd,
    agentPath,
    runtimeType,
    runtime,
    account,
    markedCeiling,
    sessionId,
    permission,
    settings,
  };
}
