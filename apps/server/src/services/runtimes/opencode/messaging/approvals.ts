/**
 * OpenCode tool-approval coordination: the pending-approval store behind
 * `approveTool()`, DorkOS permission-mode enforcement (NOTES.md §2), the
 * server-side auto-deny timer, and the sidecar call that answers a request.
 *
 * The event mapper surfaces every `permission.asked` it is handed; MODE
 * enforcement lives here — {@link enforceApprovals} is the pass the runtime
 * facade runs every mapped turn event through: `bypassPermissions` auto-answers
 * everything, `acceptEdits` auto-answers edit-type permissions, and anything
 * else — including unknown future modes and permission keys nobody has seen —
 * falls through to the safe default of asking the user.
 *
 * Every forwarded request uses the attended approval profile
 * (spec `ask-parks-on-timeout`). The mapper advertises its countdown
 * on `approval_required`. At the end of the countdown the card parks, as
 * derived by `listPendingInteractions`. The store auto-denies the request
 * at the profile's terminal deadline.
 *
 * **One thing here is unverified, and it is stated rather than assumed.**
 * Whether the OpenCode sidecar applies an expiry of its own to an unanswered
 * `Permission` is not settled by anything in `@opencode-ai/sdk`'s surface or in
 * this directory, and it cannot be settled by reading — it needs one live turn
 * held past ten minutes (spec `ask-parks-on-timeout`, "What is not done"). If
 * the sidecar DOES expire one, DorkOS's park outlives it: the card stays
 * answerable here, and an answer given after that point meets a permission the
 * sidecar has already dropped — the respond call fails, or its
 * `permission.replied` echo arrives with nobody's decision on it and
 * {@link PendingApprovalStore.consumeExpired} is the only thing that could tell
 * the two apart. Until somebody runs that turn, this module claims a park for
 * OpenCode only as far as DorkOS's own timer goes.
 *
 * **What OpenCode does NOT get: a park notice.** The Claude adapter pushes a
 * `system_status` line at ten minutes through its own event queue. This pass is
 * a generator over the sidecar's stream with no seam to inject a DorkOS-authored
 * event, so the card and the room lane park identically and the "I am waiting
 * here" sentence is claude-code's only. Named here rather than discovered later.
 * (The one line this pass does write is the load gate's "waiting for the
 * computer" status, and only because the pass itself is what waits:
 * `load-gate-hold.ts` yields it from inside the wait.)
 *
 * @module services/runtimes/opencode/approvals
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { DirectoryGrant, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ApprovalEvent, PermissionModeId, StreamEvent } from '@dorkos/shared/types';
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
import { resolveGrantVerdict } from './directory-grants.js';
import { installedPackageReadGrants } from './package-grants.js';
import { protectedFileVerdict } from './protected-files.js';
import { turnProtectedRoots } from '../../shared/policy/turn-protected-roots.js';
import type { ProtectedPathRoots } from '../../../core/protected-paths/protected-path-check.js';
import { checkShellCommand } from '../../shared/policy/package-hooks.js';
import { checkShellProtectedWrites } from '../../shared/policy/shell-protected-writes.js';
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
 * The only OpenCode permission responses DorkOS ever sends. `always` is
 * deliberately excluded: it would persist a rule in OpenCode's own store and
 * diverge from DorkOS's approval model (NOTES.md §2).
 */
export type PermissionResponse = 'once' | 'reject';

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
  'sendPermissionMode' | 'permissionCeiling'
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
 * Answer one permission request on the sidecar (`once` approve / `reject`
 * deny). `POST /session/{id}/permissions/{permissionID}` is the route the
 * SDK client exposes, and 1.18.15 still serves it: a live approve and a live
 * deny were both accepted (200) and both echoed back as `permission.replied`
 * (2026-08-11, DOR-1147). It names the session, so OpenCode routes it to the
 * session's own folder. The sidecar has since grown a second spelling
 * (`POST /permission/{requestID}/reply`) that the SDK does not expose yet and
 * that names no session. Only a refusal that must tell the model why uses it
 * ({@link rejectPermissionWithReason}); everything else answers here.
 *
 * @param provider - Sidecar client source, routed by `target.cwd`
 * @param target - The OpenCode session that RAISED the request, and its cwd
 * @param permissionID - `Permission.id` to answer
 * @param response - `once` to approve, `reject` to deny
 */
export async function respondPermission(
  provider: OpenCodeClientProvider,
  target: { ocSessionId: string; cwd: string },
  permissionID: string,
  response: PermissionResponse
): Promise<void> {
  const client = await provider.getClient(target.cwd);
  const result = await client.postSessionIdPermissionsPermissionId({
    path: { id: target.ocSessionId, permissionID },
    body: { response },
  });
  if (result.error !== undefined) {
    throw new Error(`OpenCode permission respond failed: ${JSON.stringify(result.error)}`);
  }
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
 * The SDK's v1 route takes no message. The sidecar's own
 * `POST /permission/{requestID}/reply` takes `{reply, message}` (typed in the
 * pinned 1.19.3's v2 SDK). The v1 client has no method for it, so the route is
 * named on the v1 method's request, whose options spread over its own URL.
 *
 * That route names no session, so OpenCode finds the ask by `?directory=`:
 * left out, it looks in the folder the sidecar was started in, boots that
 * folder (about 70 s on the pinned binary, offline) and answers "not found"
 * (DOR-5248). So the session's stored folder rides along, and the attempt is
 * bounded by {@link REASON_REPLY_TIMEOUT_MS}. If the sidecar will not take it
 * in time, the plain reject still lands: a refusal never turns into an
 * approval or a hanging ask.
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
  target: { ocSessionId: string; cwd: string; directory: string },
  permissionID: string,
  message: string
): Promise<void> {
  const client = await provider.getClient(target.cwd);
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
  await respondPermission(provider, target, permissionID, 'reject');
}

/**
 * Check one `bash` ask: the protected-files list first, at every level
 * (`shell-protected-writes.ts`, DOR-4522), then the installed packages' own
 * shell guards (DOR-4379).
 *
 * The command rides the ask's `metadata.command`. One that names none is
 * refused at Full, and when a package's shell check applies (see
 * `checkShellCommand`); a check that throws is refused too.
 *
 * @param deps - The runtime state, for the live permission mode
 * @param turn - The turn's routing: session and working directory
 * @param approval - The mapped `bash` ask
 * @param check - The turn's protected roots, whether the ask runs at Full, and whether it gets a card
 */
async function shellGuardVerdict(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  approval: ApprovalEvent,
  check: { roots: ProtectedPathRoots; full: boolean; raisesCard: boolean }
): Promise<{ allowed: true } | { allowed: false; reason: string; reasonType: string }> {
  let command: string | undefined;
  let start: string | null = null;
  try {
    const parsed = JSON.parse(approval.input) as { command?: unknown; dorkosWorkdir?: unknown };
    command = typeof parsed.command === 'string' ? parsed.command : undefined;
    start = shellStartFolder(parsed, turn);
  } catch {
    command = undefined;
  }
  const listed = await checkShellProtectedWrites({
    command,
    start,
    raisesCard: check.raisesCard,
    roots: check.roots,
    full: check.full,
    runtime: 'opencode',
    ...(deps.shellCheck ? { check: deps.shellCheck } : {}),
  });
  if (!listed.allowed) return { ...listed, reasonType: 'protected_path' };
  const permissionMode = deps.registry.get(turn.sessionId)?.permissionMode;
  try {
    const verdict = await checkShellCommand({
      runtime: 'opencode',
      cwd: turn.cwd,
      command,
      sessionId: turn.sessionId,
      ...(permissionMode !== undefined ? { permissionMode } : {}),
    });
    return verdict.allowed ? verdict : { ...verdict, reasonType: 'package_hook' };
  } catch (err) {
    logger.warn('[PackageHooks] OpenCode shell check failed', logError(err));
    return {
      allowed: false,
      reasonType: 'package_hook',
      reason: "DorkOS could not run this project's safety checks, so this command was blocked.",
    };
  }
}

/**
 * The folder an OpenCode `bash` call starts in: its `workdir` against the session's folder, as
 * OpenCode resolves it, or the session's folder when it names none. `null` when the call's own
 * input wasn't seen, so nothing says where it runs.
 *
 * @param input - The ask's input, as the event mapper wrote it.
 * @param input.dorkosWorkdir - The call's `workdir`; `null` for none; absent when unseen.
 * @param turn - The turn, for the session's folder.
 * @internal Exported for testing.
 */
export function shellStartFolder(
  input: { dorkosWorkdir?: unknown },
  turn: Pick<ApprovalRouting, 'cwd' | 'directory'>
): string | null {
  if (!('dorkosWorkdir' in input)) return null;
  const base = turn.directory || turn.cwd;
  const workdir = input.dorkosWorkdir;
  // OpenCode takes an empty `workdir` as none.
  if (workdir === null || workdir === '') return realFolder(base);
  return typeof workdir === 'string' ? realFolder(path.resolve(base, workdir)) : null;
}

/**
 * Where a folder really is, its links followed, since the shell runs there and `..` climbs from
 * there; as named when it isn't there yet (Security S1).
 */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/**
 * Permission-mode enforcement on the mapped turn stream (NOTES.md §2):
 * auto-approvable requests are answered `once` and SUPPRESSED (the user
 * never sees a card); forwarded requests are tracked with an auto-deny
 * timer; `permission.replied` echoes (`interaction_cancelled`) clear the
 * pending record so the timer cannot deny an already-answered request.
 * The mode is read live from the registry so a mid-turn PATCH applies to
 * the very next request.
 *
 * Every answer — auto-approve, auto-deny, and the record `approveTool()`
 * later resolves — is addressed to the session that ASKED, which for a
 * subagent's prompt is its child session rather than the turn's (DOR-1126).
 *
 * A heavy `bash` ask first waits for the machine's line (`load-gate-hold.ts`,
 * DOR-4209), and only then reaches the decision below, unchanged; a call's
 * `tool_call_end` gives its slot back.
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
  yield* holdHeavyShell(
    {
      turn,
      approval: event.data as ApprovalEvent,
      slots: deps.approvals.heavyJobs,
      ...(deps.loadGate ? { deps: deps.loadGate } : {}),
    },
    () => decideApproval(deps, turn, event),
    () => refuseStoppedAsk(deps, turn, event.data as ApprovalEvent)
  );
}

/**
 * What the person and the model read about a heavy command whose chat was stopped while it waited.
 *
 * @internal Exported for testing.
 */
export const STOPPED_WHILE_WAITING_REASON = 'The chat was stopped, so this command did not run.';

/**
 * Refuse an ask whose chat was stopped while it waited for the machine's line, the way a shell
 * guard's refusal is given: a reject the model reads, and a `permission_denied` the person sees.
 * Never the level's auto-approve: nobody is left in the turn to act for.
 */
async function* refuseStoppedAsk(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  approval: ApprovalEvent
): AsyncGenerator<StreamEvent> {
  const askedIn =
    turn.permissions.pendingPermissionSessions.get(approval.toolCallId) ?? turn.ocSessionId;
  await rejectPermissionWithReason(
    deps.provider,
    { ocSessionId: askedIn, cwd: turn.cwd, directory: turn.directory },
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

/**
 * The decision {@link enforceApprovals} makes for one mapped event, after any
 * wait for the machine's line: what it always was.
 */
async function* decideApproval(
  deps: ApprovalGateDeps,
  turn: ApprovalRouting,
  event: StreamEvent
): AsyncGenerator<StreamEvent> {
  const { sessionId, cwd } = turn;
  if (event.type === 'approval_required') {
    // StreamEvent's `type`/`data` are not a discriminated pair; the mapper
    // guarantees an ApprovalEvent body under this type.
    const approval = event.data as ApprovalEvent;
    // Cast, not proven by this file: `resolveApprovalDecision` above
    // compares `mode` against LITERAL enum names (`'bypassPermissions'`,
    // `'acceptEdits'`) to decide auto-approval, and does derive meaning from
    // the name — unlike the display-only narrowings in the runtime facade.
    // The actual invariant that keeps this registry holding only opencode's
    // own enum-shaped ids is enforced remotely, in
    // `routes/sessions.ts`'s `rejectUndeclaredPermissionMode` gate on
    // `PATCH /api/sessions/:id` — NOT by anything in this registry or this
    // adapter. `resolveApprovalDecision`'s own literal-name fallback (any
    // unmatched mode asks) is what keeps an id that gate never checked from
    // silently escalating here, so this stays safe even if the invariant
    // above is ever violated by a direct runtime caller that bypasses the
    // HTTP route's check.

    // The session that raised THIS ask. A subagent's prompt belongs to its
    // child session, and `POST /session/{id}/permissions/{permissionID}` is
    // per-session — the turn's own id would not find it. The fallback keeps a
    // request the mapper never recorded (a recovery path, a shape change)
    // answerable on the turn's own session rather than dropping it.
    const askedIn =
      turn.permissions.pendingPermissionSessions.get(approval.toolCallId) ?? turn.ocSessionId;
    // ## Read LIVE, at approval time — and that is why `updateSession` on this
    // runtime never reports a change as pending (DOR-1435)
    //
    // The registry is consulted per ask, so a permission mode changed while a
    // turn is streaming governs the very next tool this turn asks about. That
    // makes `{ updated: true }` in `opencode-runtime.ts` an honest answer, not
    // an unaudited one: there is no window where the person's stricter choice
    // is saved but the run is still enjoying the looser one. The other two
    // adapters cannot say that — Claude's CLI stops calling back at all under a
    // mode that never asks, and Codex's sandbox is fixed when the turn starts —
    // which is exactly why they DO report it. Do not "align" this one with them.
    // This turn's folder grants answer first, and in every mode: a refusal
    // inside a `read` grant has to beat `bypassPermissions`, which would
    // otherwise approve the write below. A refusal that cannot be delivered
    // falls to the person's card, never to the mode's auto-approve.
    const roots = turn.protectedRoots ?? turnProtectedRoots(cwd);
    const fileVerdict = protectedFileVerdict(approval, roots);
    if (fileVerdict !== undefined) {
      if (fileVerdict === 'deny')
        logger.warn('[ProtectedFiles] Refused an OpenCode native file operation', {
          sessionId,
          toolName: approval.toolName,
        });
      // Do not turn a failed refusal into an answerable approval card.
      await respondPermission(
        deps.provider,
        { ocSessionId: askedIn, cwd },
        approval.toolCallId,
        fileVerdict === 'deny' ? 'reject' : 'once'
      );
      return;
    }
    // The shell's own checks answer next, before folder grants and before the
    // mode's auto-approve, so Full cannot skip them: the protected-files list
    // (DOR-4522), then an installed package's own guards. OpenCode has no
    // hooks of its own (DOR-4379).
    const liveMode = readOpenCodeTurnMode(deps.registry, sessionId, turn.sendPermissionMode);
    const mode = effectiveApprovalMode(liveMode, turn.permissionCeiling);
    if (approval.toolName === 'bash') {
      const full = mode === 'bypassPermissions';
      // A `bash` call is put to a person unless this mode approves it (grants never answer one).
      const raisesCard = resolveApprovalDecision(mode, 'bash') !== 'auto-approve';
      const verdict = await shellGuardVerdict(deps, turn, approval, { roots, full, raisesCard });
      if (!verdict.allowed) {
        // The model reads the guard's words as the tool's error (DOR-4447);
        // the person sees them on the event below.
        await rejectPermissionWithReason(
          deps.provider,
          { ocSessionId: askedIn, cwd, directory: turn.directory },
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
    if (grantVerdict !== undefined) {
      try {
        await respondPermission(
          deps.provider,
          { ocSessionId: askedIn, cwd },
          approval.toolCallId,
          grantVerdict === 'allow' ? 'once' : 'reject'
        );
        return; // Answered by the grant — never surfaces as a card.
      } catch (err) {
        logger.warn(
          '[OpenCodeRuntime] folder-grant answer failed — forwarding to the user',
          logError(err)
        );
      }
    }
    if (
      grantVerdict !== 'deny' &&
      resolveApprovalDecision(mode, approval.toolName) === 'auto-approve'
    ) {
      try {
        await respondPermission(
          deps.provider,
          { ocSessionId: askedIn, cwd },
          approval.toolCallId,
          'once'
        );
        return; // Auto-answered — never surfaces as a card.
      } catch (err) {
        // Degrade safely: a failed auto-approve falls back to asking the
        // user rather than leaving the turn blocked on a ghost permission.
        logger.warn(
          '[OpenCodeRuntime] auto-approve failed — forwarding to the user',
          logError(err)
        );
      }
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
 * held DorkOS tool answers at once (C10-5b).
 *
 * @param opts - The send's options.
 * @param storedMode - The chat's stored permission mode.
 */
export function sendAskFacts(
  opts:
    | Pick<
        MessageOpts,
        'permissionMode' | 'permissionCeiling' | 'unattended' | 'unattendedApprovals'
      >
    | undefined,
  storedMode: PermissionModeId | undefined
): { full: boolean; sendPermissionMode: PermissionModeId | undefined; unattended: boolean } {
  return {
    full: effectiveApprovalMode(storedMode, opts?.permissionCeiling) === 'bypassPermissions',
    sendPermissionMode: opts?.permissionMode,
    unattended: opts?.unattended === true || opts?.unattendedApprovals === true,
  };
}
