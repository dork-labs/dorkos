/**
 * OpenCode tool-approval coordination: the pending-approval store behind
 * `approveTool()`, DorkOS permission-mode enforcement (NOTES.md §2), the
 * server-side auto-deny timer, and the sidecar call that answers a request.
 *
 * The event mapper surfaces every `permission.asked` it is handed; MODE
 * enforcement lives here — {@link enforceApprovals} is the pass the runtime
 * facade runs every mapped turn event through. After mandatory safeguards,
 * `bypassPermissions` auto-answers eligible requests, `acceptEdits` auto-answers edit-type permissions, and anything
 * else — including unknown future modes and permission keys nobody has seen —
 * falls through to the safe default of asking the user.
 *
 * Every forwarded request uses the attended approval profile
 * (spec `ask-parks-on-timeout`). The mapper advertises its countdown
 * on `approval_required`. At the end of the countdown the card parks, as
 * derived by `listPendingInteractions`. The store auto-denies the request
 * at the profile's terminal deadline.
 *
 * The sidecar's own expiry remains unverified past ten minutes. A late
 * answer to a dropped ask can fail or arrive after expiry. See the
 * ask-parks-on-timeout spec and PendingApprovalStore.consumeExpired.
 * OpenCode has no park notice. Its event stream can report waits and
 * lost permission replies that it observes directly.
 *
 * @module services/runtimes/opencode/approvals
 */
import type { DirectoryGrant, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OpencodeClient } from '@opencode-ai/sdk';
import type {
  ApprovalEvent,
  PermissionModeId,
  StreamEvent,
  InterruptReceipt,
} from '@dorkos/shared/types';
import { logger, logError } from '../../../../lib/logger.js';
import { logRefusal } from '../../../telemetry/refusals.js';
import type { OpenCodePermissionState } from '../events/session-event-mapper.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import type { OpenCodeSessionRegistry } from '../sessions/session-registry.js';
import {
  effectiveApprovalMode,
  readOpenCodeTurnMode,
  type OpenCodeTurnOptions,
} from './turn-options.js';
import {
  alreadyAnswered,
  answerAutomatically,
  reserveReply,
  refuseUnconfirmedShell,
  respondPermission,
} from './permissions/reply.js';
import { resolveGrantVerdict } from './directory-grants.js';
import { installedPackageReadGrants } from './package-grants.js';
import {
  confirmEarlySearch,
  confirmEarlyShell,
  earlyShellOwner,
} from './permissions/early-search.js';
import { editNeedsPerson, protectedFileVerdict } from './protected-files.js';
import { turnProtectedRoots } from '../../shared/policy/turn-protected-roots.js';
import type { ProtectedPathRoots } from '../../../core/protected-paths/protected-path-check.js';
import { heldEditRefusal, recordHeldRefusal, shellGuardVerdict } from './ask-guards.js';
import { turnHeldFolders } from '../../shared/policy/held-folders.js';
import type { ShellChecker } from '../../claude-code/shell-guard/guard-host.js';
import type { RuntimeWaitDeps } from '../../../core/load-gate/runtime-wait.js';
import { HeavyShellSlots, holdHeavyShell } from './load-gate-hold.js';
import {
  resolveApprovalDecision as resolveOrdinaryApprovalDecision,
  type ApprovalDecision,
} from '../../shared/policy/approvals.js';
import { PendingApprovalRegistry } from '../../shared/timing/pending-approval-registry.js';

export type { ApprovalDecision };
export { effectiveApprovalMode };

/**
 * Permission keys `acceptEdits` auto-approves. `edit` is the exact string the
 * 1.18.15 sidecar sends when a write is gated (live-verified 2026-08-11);
 * anything not listed asks the user — the safe default.
 */
const EDIT_PERMISSION_TYPES = new Set(['edit']);

/**
 * Resolve what to do with a permission request under a session's DorkOS mode.
 * Unknown modes (`plan`, `dontAsk`, `auto`, future additions) deliberately
 * fall through to `ask` — never silently escalate.
 *
 * That fall-through is also why the parameter is a {@link PermissionModeId} and
 * not the narrow enum: a mode id is whatever its runtime declared (DOR-885), and
 * an id this function has no rule for is an id nobody consented to skip an
 * approval for.
 *
 * @param mode - The session's effective DorkOS permission mode
 * @param permissionType - The request's permission key (`bash`, `edit`, `webfetch`, …)
 */
export function resolveApprovalDecision(
  mode: PermissionModeId | undefined,
  permissionType: string
): ApprovalDecision {
  return resolveOrdinaryApprovalDecision(
    mode,
    EDIT_PERMISSION_TYPES.has(permissionType) ? 'edit' : 'other'
  );
}

/** One forwarded, still-unanswered permission request. */
interface PendingApproval {
  /** OpenCode-native session id — the respond endpoint's path param. */
  ocSessionId: string;
  /** Working directory for `getClient` routing. */
  cwd: string;
  /** The permission's key (`bash`, `edit`, …), for the auto-deny log line only. */
  toolName?: string;
  /** Server epoch ms this request was registered, for the auto-deny `waitedMs`. */
  startedAt: number;
}

/**
 * Tracks forwarded approval requests per DorkOS session so `approveTool()`
 * can resolve them, and auto-denies any the user never answers.
 */
export class PendingApprovalStore {
  /** DorkOS session id → permission id → pending record. */
  private readonly pending = new PendingApprovalRegistry<PendingApproval>();

  /**
   * Permission ids this store auto-denied because nobody answered, per session,
   * waiting for their echo to claim them.
   *
   * The auto-deny is answered by the sidecar exactly like a person's rejection —
   * one ordinary `permission.replied` — so the echo alone cannot say whether a
   * person decided or a timer did. That distinction is the whole difference
   * between "expired" and "withdrawn" in the transcript, and this is the only
   * place that still knows it. An id is consumed by its echo, and
   * {@link PendingApprovalStore.clearSession} drops any whose echo never came.
   */
  private readonly expired = new Map<string, Set<string>>();

  /**
   * The machine-wide load gate's slots for heavy `bash` calls still running (DOR-4209), given back
   * with everything else here when a turn's approvals are cleared.
   */
  readonly heavyJobs = new HeavyShellSlots();

  /**
   * Track a forwarded request and arm its auto-deny timer.
   *
   * The card counts down for ten minutes, then parks and says the agent is
   * waiting. The timer sends a `reject` to the sidecar only after four hours.
   *
   * @param sessionId - DorkOS session the request belongs to
   * @param permissionId - `Permission.id` (the `approval_required.toolCallId`)
   * @param entry - Respond-routing info for the request, plus the permission's
   *   key (`toolName`) for the auto-deny log line — never logged content, only
   *   what was asked and how long it waited.
   * @param onTimeout - Invoked once when the timer fires (after the record is removed)
   */
  register(
    sessionId: string,
    permissionId: string,
    entry: { ocSessionId: string; cwd: string; toolName?: string },
    onTimeout: () => void
  ): void {
    // Re-registration (an upstream re-publish of the same permission) replaces
    // the record — cancel the superseded timer so it cannot double-deny, and
    // drop any expiry recorded for the PREVIOUS incarnation of this id. A
    // re-published permission is a live question again; leaving the old mark
    // set would stamp `timeout` on the echo of a person's real answer and file
    // their decision as "nobody was there".
    this.take(sessionId, permissionId);
    this.consumeExpired(sessionId, permissionId);
    const startedAt = Date.now();
    // The PARK CEILING, not the countdown: past ten minutes the card says the
    // agent is waiting, and this is when the agent actually gives up (spec
    // `ask-parks-on-timeout` §6). The mapper still advertises the countdown,
    // which is what the person watches.
    const record = { ...entry, startedAt };
    this.pending.insert(sessionId, permissionId, record, 'attended', (expired) => {
      const forSession = this.expired.get(sessionId) ?? new Set<string>();
      forSession.add(permissionId);
      this.expired.set(sessionId, forSession);
      // The only DURABLE trace an expired prompt leaves (DOR-803) — the
      // claude-code adapter's `logInteractionTimeout` companion, so "DorkOS
      // writes a line saying which agent gave up" holds for every runtime, not
      // just one. `silent`: OpenCode has no park notice of its own (see this
      // module's TSDoc), so this line is the only record at all. Nothing from
      // the request's input is logged — only what it was and how long it
      // waited.
      const waitedMs = Date.now() - expired.startedAt;
      logRefusal(
        `[opencode] nobody answered in ${Math.round(waitedMs / 60_000)}m, so this was denied`,
        {
          reason: 'interaction_expired',
          visibility: 'silent',
          sessionId,
          detail: {
            interactionId: permissionId,
            kind: 'approval',
            toolName: expired.toolName,
            waitedMs,
          },
        }
      );
      onTimeout();
    });
  }

  /**
   * Remove and return a pending record, disarming its timer. Returns null when
   * nothing is pending under that id (already answered, timed out, or unknown).
   */
  take(sessionId: string, permissionId: string): { ocSessionId: string; cwd: string } | null {
    const entry = this.pending.take(sessionId, permissionId);
    return entry ? { ocSessionId: entry.ocSessionId, cwd: entry.cwd } : null;
  }

  /**
   * Whether this permission was auto-denied by its timer rather than by a
   * person, consuming the fact. Answered once: the echo that clears the card is
   * the one event that needs to carry the reason.
   *
   * @param sessionId - DorkOS session the request belonged to
   * @param permissionId - `Permission.id` from the resolution echo
   */
  consumeExpired(sessionId: string, permissionId: string): boolean {
    const forSession = this.expired.get(sessionId);
    if (!forSession?.delete(permissionId)) return false;
    if (forSession.size === 0) this.expired.delete(sessionId);
    return true;
  }

  /**
   * Drop every pending record for a session (turn teardown) — timers are
   * disarmed; nothing is responded (the turn ending already resolved them
   * upstream, or the sidecar is gone). Unclaimed expiries go with them: an echo
   * that has not arrived by teardown is never going to. So do the turn's
   * heavy-job slots: whatever its calls were doing, the turn is over.
   */
  clearSession(sessionId: string): void {
    this.heavyJobs.endSession(sessionId);
    this.expired.delete(sessionId);
    this.pending.clear(sessionId);
  }
}

/**
 * Everything one turn needs to enforce and answer its permission requests.
 *
 * `ocSessionId` is the turn's own OpenCode session; `permissions` is where the
 * mapper recorded which session each individual ask came from, because a
 * subagent raises its prompts in its own CHILD session and only that session
 * can take the answer (DOR-1126).
 */
export interface ApprovalRouting extends Pick<
  OpenCodeTurnOptions,
  'sendPermissionMode' | 'permissionCeiling' | 'runId'
> {
  sessionId: string;
  ocSessionId: string;
  cwd: string;
  /**
   * The folder OpenCode stores the session under (`Session.directory`). A reply
   * that names no session is routed by it (DOR-5248); a child session's asks
   * live in the same folder.
   */
  directory: string;
  permissions: OpenCodePermissionState;
  /**
   * The folders THIS turn was granted (spec `agent-home-desk` §4.4). Consulted
   * before the session's mode: a reach inside one is allowed, a file write into
   * a `read` one is refused in every mode (`directory-grants.ts`).
   */
  grants?: readonly DirectoryGrant[];
  /** Native file refusals precede grants and Full mode. */
  protectedRoots?: ProtectedPathRoots;
  /** The original client and turn. A lost reply must never stop a replacement turn. */
  automaticReply?: {
    answered?: Set<string>;
    client: OpencodeClient;
    ownsSession: () => boolean;
    stop: () => Promise<InterruptReceipt>;
  };
  /** The turn's own stop: it ends a heavy `bash` ask's wait for the machine's line. */
  signal?: AbortSignal;
}

/**
 * The runtime state {@link enforceApprovals} reads and mutates, passed as one
 * object because enforcement is a free function rather than a method on the
 * facade: the sidecar client source it answers through, the pending-approval
 * store `approveTool()` shares, and the registry the effective mode is read
 * from live.
 */
export interface ApprovalGateDeps {
  /** Sidecar client source, routed by working directory. */
  provider: OpenCodeClientProvider;
  /** The runtime's pending-approval store (auto-deny timers live in it). */
  approvals: PendingApprovalStore;
  /** Tracked sessions — the live source of a session's permission mode. */
  registry: OpenCodeSessionRegistry;
  /** The machine-wide load gate a heavy `bash` ask waits in (tests; the server's own otherwise). */
  loadGate?: RuntimeWaitDeps;
  /** The shell guard's check a `bash` ask goes through (tests; the server's own otherwise). */
  shellCheck?: ShellChecker;
}

/**
 * How long a refusal waits on the reason route before it rejects plainly
 * (DOR-5248). The route answers in milliseconds when it is addressed right; the
 * bound is for a sidecar that is slow or wedged, so a refusal never stalls.
 *
 * @internal Exported for testing.
 */
export const REASON_REPLY_TIMEOUT_MS = 2_000;

/**
 * Refuse one permission request and tell the model why (DOR-4447), as the
 * DorkOS runtime does: a bare reject reaches the model only as OpenCode's
 * "The user rejected permission to use this specific tool call.", and it ends
 * OpenCode's loop, where a reason goes back to the model as the tool's error.
 *
 * The SDK's v1 method accepts the v2 URL, which supports a reason. It
 * needs the session's stored directory or the sidecar starts a different
 * folder (DOR-5248). Bound the wait, then fall back to a plain refusal
 * while the same request is still current.
 *
 * @param provider - Sidecar client source, routed by `target.cwd`
 * @param target - The OpenCode session that RAISED the request, the turn's cwd,
 *   and the folder OpenCode stores the session under (`Session.directory`)
 * @param permissionID - `Permission.id` to answer (the reply route's `requestID`)
 * @param message - Why it was refused, for the model
 * @internal Exported for testing.
 */
export async function rejectPermissionWithReason(
  provider: OpenCodeClientProvider,
  target: {
    ocSessionId: string;
    cwd: string;
    directory: string;
    owner?: ApprovalRouting['automaticReply'];
    current?: () => boolean;
  },
  permissionID: string,
  message: string
): Promise<void> {
  if (target.current && !target.current()) return;
  if (!reserveReply(target.owner, target.ocSessionId, permissionID)) return;
  const client = target.owner?.client ?? (await provider.getClient(target.cwd));
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve('no answer in time');
    }, REASON_REPLY_TIMEOUT_MS);
    timer.unref?.();
  });
  // Never rejects: the race below must not leave a failure nobody awaits.
  const replied = (async (): Promise<true | string> => {
    try {
      const result = (await client.postSessionIdPermissionsPermissionId({
        url: '/permission/{requestID}/reply',
        path: { requestID: permissionID },
        query: { directory: target.directory },
        body: { reply: 'reject', message },
        signal: stop.signal,
      } as never)) as { data?: unknown; error?: unknown };
      // The route answers `true` once it took the reply. Anything else (an
      // error, a page some other route served) is not proof.
      if (result.data === true) return true;
      return JSON.stringify(result.error ?? result.data ?? null);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  })();
  try {
    const outcome = await Promise.race([replied, expired]);
    if (outcome === true) return;
    logger.warn('[OpenCodeRuntime] reject with a reason not confirmed; rejecting without one', {
      error: outcome,
    });
  } finally {
    clearTimeout(timer);
  }
  if (target.current && !target.current()) return;
  if (target.owner && !target.owner.ownsSession()) return;
  await respondPermission(provider, { ...target, client }, permissionID, 'reject');
}

/**
 * Confirm early shell requests before the load gate. After waiting, apply the
 * live mode and all guards, then answer only the session that raised the ask.
 * Approval cards expire on a timer. Permission replies clear that timer.
 *
 * @param deps - The runtime state this pass reads (see {@link ApprovalGateDeps})
 * @param turn - The turn's approval routing (see {@link ApprovalRouting})
 * @param event - One mapped StreamEvent from this turn
 */
export async function* enforceApprovals(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  event: StreamEvent
): AsyncGenerator<StreamEvent> {
  if (event.type === 'tool_call_end') {
    deps.approvals.heavyJobs.finish(
      turn.sessionId,
      (event.data as { toolCallId: string }).toolCallId
    );
  }
  if (event.type !== 'approval_required') {
    yield* decideApproval(deps, turn, event);
    return;
  }
  const ask = event.data as ApprovalEvent;
  const { ocSessionId } = turn;
  const id = ask.toolCallId;
  const askedIn = turn.permissions.pendingPermissionSessions.get(id) ?? ocSessionId;
  if (alreadyAnswered(turn.automaticReply, askedIn, id)) return;
  const early = earlyShellOwner(turn, ask);
  const current = early ?? (() => true);
  const approval = early ? await confirmEarlyShell(turn, ask) : ask;
  if (!current()) return;
  if (!approval) {
    yield* refuseUnconfirmedShell(
      deps.provider,
      turn,
      ocSessionId,
      id,
      'OpenCode couldn’t confirm the command and its folder. Try again.'
    );
    return;
  }
  yield* holdHeavyShell(
    {
      turn,
      approval,
      slots: deps.approvals.heavyJobs,
      current,
      ...(deps.loadGate ? { deps: deps.loadGate } : {}),
    },
    () => decideApproval(deps, turn, { ...event, data: approval }, current),
    () => refuseStoppedAsk(deps, turn, approval, current)
  );
}

/**
 * Message for a Stop during a load-gate wait. @internal Exported for testing.
 */
export const STOPPED_WHILE_WAITING_REASON = 'The chat was stopped, so this command did not run.';

function reasonTarget(turn: ApprovalRouting, ocSessionId: string, current: () => boolean) {
  const { cwd, directory, automaticReply: owner } = turn;
  return { ocSessionId, cwd, directory, owner, current };
}

async function* refuseStoppedAsk(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  current: () => boolean
): AsyncGenerator<StreamEvent> {
  const askedIn =
    turn.permissions.pendingPermissionSessions.get(approval.toolCallId) ?? turn.ocSessionId;
  await rejectPermissionWithReason(
    deps.provider,
    reasonTarget(turn, askedIn, current),
    approval.toolCallId,
    STOPPED_WHILE_WAITING_REASON
  );
  yield {
    type: 'permission_denied',
    data: {
      toolCallId: approval.toolCallId,
      toolName: approval.toolName,
      reasonType: 'turn_stopped',
      reason: STOPPED_WHILE_WAITING_REASON,
      message: STOPPED_WHILE_WAITING_REASON,
    },
  };
}

async function* decideApproval(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  event: StreamEvent,
  current: () => boolean = () => true
): AsyncGenerator<StreamEvent> {
  const { sessionId, cwd } = turn;
  if (event.type === 'approval_required') {
    const approval = event.data as ApprovalEvent;
    if (!current()) return;
    // Children ask in their own session. Keep the original session for replies.
    const askedIn =
      turn.permissions.pendingPermissionSessions.get(approval.toolCallId) ?? turn.ocSessionId;
    // Refuse protected writes before grants or mode-based approval.
    const roots = turn.protectedRoots ?? turnProtectedRoots(cwd);
    // A resumed session can run in a stored directory different from the launch folder.
    // Resolve native requests there as well, preserving denials under either spelling.
    const checked =
      approval.toolName !== 'bash' && turn.permissions.earlyTool?.has(approval.toolCallId)
        ? await confirmEarlySearch(turn, approval, askedIn)
        : approval;
    const launchVerdict = protectedFileVerdict(checked, roots);
    const fileVerdict =
      launchVerdict === 'deny' || !turn.directory || turn.directory === roots.cwd
        ? launchVerdict
        : protectedFileVerdict(checked, {
            ...roots,
            cwd: turn.directory,
            agentFolders: [...roots.agentFolders, turn.directory],
          });
    if (fileVerdict !== undefined) {
      if (fileVerdict === 'deny')
        logger.warn('[ProtectedFiles] Refused an OpenCode native file operation', {
          sessionId,
          toolName: approval.toolName,
        });
      // Do not turn a failed refusal into an answerable approval card.
      yield* answerAutomatically(
        deps.provider,
        turn,
        askedIn,
        approval.toolCallId,
        fileVerdict === 'deny' ? 'reject' : 'once'
      );
      return;
    }
    // A held turn may not change a folder whose code runs with no click (DOR-5023), in any mode.
    const heldFolders = await turnHeldFolders({ ...turn, runId: turn.runId }, roots);
    if (!current()) return;
    const heldEdit = heldFolders && heldEditRefusal(turn, approval, heldFolders);
    if (heldFolders && heldEdit) {
      recordHeldRefusal(turn, approval, heldFolders.heldBy);
      await rejectPermissionWithReason(
        deps.provider,
        reasonTarget(turn, askedIn, current),
        approval.toolCallId,
        heldEdit
      );
      yield {
        type: 'permission_denied',
        data: {
          toolCallId: approval.toolCallId,
          toolName: approval.toolName,
          reasonType: 'held_folder',
          reason: heldEdit,
          message: heldEdit,
        },
      };
      return;
    }
    // The shell's own checks answer next, before folder grants and before the
    // mode's auto-approve, so Full cannot skip them: the protected-files list
    // (DOR-4522), then an installed package's own guards. OpenCode has no
    // hooks of its own (DOR-4379).
    const currentMode = () =>
      effectiveApprovalMode(
        readOpenCodeTurnMode(deps.registry, sessionId, turn.sendPermissionMode),
        turn.permissionCeiling
      );
    const mode = currentMode();
    if (approval.toolName === 'bash') {
      const full = mode === 'bypassPermissions';
      // A `bash` call is put to a person unless this mode approves it (grants never answer one).
      const raisesCard = resolveApprovalDecision(mode, 'bash') !== 'auto-approve';
      const verdict = await shellGuardVerdict(deps, turn, approval, {
        roots,
        full,
        raisesCard,
        ...(heldFolders ? { heldFolders } : {}),
      });
      if (!current()) return;
      // A change during a slow guard must never grant the old level's authority.
      // A declined Stop can leave the sidecar sending new or repeated asks.
      // The automatic reply path remembers which ones were already answered.
      if (mode !== currentMode() || turn.signal?.aborted) {
        yield* refuseUnconfirmedShell(
          deps.provider,
          turn,
          askedIn,
          approval.toolCallId,
          turn.signal?.aborted
            ? STOPPED_WHILE_WAITING_REASON
            : 'Permissions changed during the check. Try again.'
        );
        return;
      }
      if (!verdict.allowed) {
        // The model reads the guard's words as the tool's error (DOR-4447);
        // the person sees them on the event below.
        await rejectPermissionWithReason(
          deps.provider,
          reasonTarget(turn, askedIn, current),
          approval.toolCallId,
          verdict.reason
        );
        yield {
          type: 'permission_denied',
          data: {
            toolCallId: approval.toolCallId,
            toolName: approval.toolName,
            reasonType: verdict.reasonType,
            reason: verdict.reason,
            message: verdict.reason,
          },
        };
        return;
      }
    }
    // Each globally installed package's own folder is a read-only grant too,
    // so a headless turn can read its installed skills and never write them
    // (DOR-4386). Read per ask: an install takes effect on the next one.
    const grantVerdict = resolveGrantVerdict(approval, [
      ...(turn.grants ?? []),
      ...installedPackageReadGrants(roots.data),
    ]);
    if (
      grantVerdict !== undefined ||
      (resolveApprovalDecision(mode, approval.toolName) === 'auto-approve' &&
        !editNeedsPerson(turn, approval))
    ) {
      yield* answerAutomatically(
        deps.provider,
        turn,
        askedIn,
        approval.toolCallId,
        grantVerdict === 'deny' ? 'reject' : 'once'
      );
      return;
    }
    deps.approvals.register(
      sessionId,
      approval.toolCallId,
      { ocSessionId: askedIn, cwd, toolName: approval.toolName },
      () => {
        void respondPermission(
          deps.provider,
          { ocSessionId: askedIn, cwd },
          approval.toolCallId,
          'reject'
        ).catch((err: unknown) =>
          logger.warn('[OpenCodeRuntime] approval auto-deny failed', logError(err))
        );
      }
    );
    yield event;
    return;
  }
  if (event.type === 'interaction_cancelled') {
    const cancelled = event.data as { interactionId: string; reason?: string };
    deps.approvals.take(sessionId, cancelled.interactionId);
    // An auto-deny is answered by the sidecar exactly like a person's
    // rejection, so the echo comes back indistinguishable from one. Restore
    // the reason here, where it is still known: downstream, `timeout` is what
    // separates an interaction that EXPIRED — an answer the system gave on
    // the person's behalf, and a receipt worth keeping — from one that was
    // withdrawn before anybody could answer it.
    if (deps.approvals.consumeExpired(sessionId, cancelled.interactionId)) {
      yield { ...event, data: { ...cancelled, reason: 'timeout' } };
      return;
    }
  }
  yield event;
}

/**
 * What a send says about asks in its turn: whether it runs at Full, the mode it requested,
 * and whether nobody is there to answer one (`unattendedApprovals` or `unattended`), so a
 * held DorkOS tool answers at once (C10-5b), and the run record its rules object binds to (C16).
 *
 * @param opts - The send's options.
 * @param storedMode - The chat's stored permission mode.
 */
export function sendAskFacts(
  opts:
    | Pick<
        MessageOpts,
        'permissionMode' | 'permissionCeiling' | 'unattended' | 'unattendedApprovals' | 'runId'
      >
    | undefined,
  storedMode: PermissionModeId | undefined
): Pick<OpenCodeTurnOptions, 'full' | 'sendPermissionMode' | 'unattended' | 'runId'> {
  return {
    ...(opts?.runId !== undefined ? { runId: opts.runId } : {}),
    full: effectiveApprovalMode(storedMode, opts?.permissionCeiling) === 'bypassPermissions',
    sendPermissionMode: opts?.permissionMode,
    unattended: opts?.unattended === true || opts?.unattendedApprovals === true,
  };
}
