/**
 * The approval driver: the thing that was missing when an eval drove a real tool
 * (DOR-498).
 *
 * A credentialed turn that asks an agent to DO something stops twice, on two
 * unrelated mechanisms, and before this existed nothing answered either one. The
 * turn sat until the harness's 90-second guard fired, so every tool-executing
 * case reported a runner error instead of a result — and the governance suite
 * could demonstrate only half of what it claims. It could show the gate refusing.
 * It could not show a granted approval letting the action through, which means a
 * gate that refused EVERYTHING would have passed it.
 *
 * ## The two prompts
 *
 * 1. **The runtime's tool permission.** In the default permission mode the
 *    claude-code runtime asks before running any tool outside its read-only /
 *    agent-communication allowlists (`messaging/interactive-handlers.ts`). It
 *    emits an `approval_required` SessionEvent onto the durable stream and waits
 *    ten minutes. Answered at `POST /api/sessions/:id/answers` (`approve` or `deny`).
 * 2. **The capability tier gate.** A `destructive` capability records a pending
 *    approval a person decides at `POST /api/approvals/:id/decision`, with a
 *    two-hour window. This is the governance mechanism itself. Since
 *    DOR-939/DOR-987 the call HOLDS while that decision is outstanding and
 *    resumes in the same turn, so what the model eventually receives is the
 *    ENDING rather than the ask.
 *
 * They are answered differently on purpose. Prompt 1 rides the SSE stream the
 * drive loop is already collecting, so it is answered REACTIVELY from
 * {@link ApprovalDriver.observe}. Prompt 2 is answered by POLLING
 * `GET /api/approvals/pending` — the same endpoint the cockpit's "Waiting On You"
 * card is built from.
 *
 * The hold does now put a `capability_approval_required` frame on the same
 * stream, and an earlier version of this note said no such event existed. The
 * poll stays anyway, and deliberately: it is the surface a PERSON answers from,
 * so answering there keeps the harness in the operator's posture rather than in
 * a session-scoped one, and it also reaches an approval raised by a path that
 * has no session to draw a card in. The frame is what the governance ORACLES
 * read (`suite/governance.ts`), which is a different question from how the
 * decision is sent.
 *
 * ## Why this is a legitimate decider, not a bypass
 *
 * `resolveDecisionAuthority` (`services/core/approvals/decision-authority.ts`)
 * refuses a caller that presents an agent identity (`X-DorkOS-Agent`) or an
 * approval token (`X-DorkOS-Approval`), and otherwise needs an authenticated user
 * when local login is on. The driver sends NEITHER header, and an eval sandbox
 * boots with login off, so it lands in the existing `local-trust` posture — the
 * same path the cockpit takes on a single-user machine. Nothing in the server was
 * loosened, branched, or given a test-only escape hatch to make this work; the
 * harness simply became the local operator it always could have been. Do not
 * "fix" a future refusal here by editing the authority check: a driver that had
 * to weaken the gate would be proving nothing.
 *
 * ## Scope is the whole point
 *
 * A driver that said yes to everything pending would be worse than no driver.
 * The "denied" governance case would inherit the "granted" case's yes and still
 * look green, because its own assertion — nothing was deleted — would hold for
 * the wrong reason. So {@link ApprovalPolicy.capability} names ONE capability id
 * and ONE decision, every other pending approval is recorded as `ignored` and
 * left alone, and tool permissions run off an ALLOWLIST with deny as the default.
 *
 * ## WHAT THE ALLOWLIST IS NOT
 *
 * It is not a sandbox. The driver can only answer prompts it is ASKED, and the
 * runtime decides what to ask about: `canUseTool` auto-allows its read-only and
 * agent-communication tool sets outright (`messaging/interactive-handlers.ts`),
 * and the SDK's own permission rules let some calls through without ever
 * reaching DorkOS. Observed on a real run (2026-07-26): `ToolSearch` and
 * `Bash` running a bare `echo` both executed with no prompt at all, while every
 * `Bash` that touched the filesystem was prompted and denied. So the allowlist
 * scopes what the HARNESS consents to, and the container (`preferDocker`) is what
 * actually bounds what a turn can do. Do not read a passing case as evidence that
 * nothing outside `allowTools` ran.
 *
 * ## Nothing here throws
 *
 * Every fault becomes a line in {@link ApprovalDriverLog.errors}. The driver runs
 * inside the SSE data handler and on a timer beside a live turn; an exception
 * escaping either would take down the collection of the very turn it exists to
 * observe, and the eval would report an infra crash instead of the evidence.
 *
 * @module evals/runner/approval-driver
 */
import type { SseFrame } from '@dorkos/test-utils/sse-test-helpers';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import { toolNameMatches } from '../oracles/stream.js';
import { emptyApprovalLog, type ApprovalDriverLog, type ApprovalPolicy } from '../types.js';
import {
  answerQuestionCard,
  denyPendingConnectionRequests,
  questionCards,
} from './interaction-answers.js';

/** How often the driver re-reads `GET /api/approvals/pending` while a turn runs. */
const DEFAULT_POLL_INTERVAL_MS = 300;

/**
 * The three fields the driver reads off a pending approval, PINNED to the real
 * cockpit-facing shape (`@dorkos/shared/approval-schemas`).
 *
 * Same reasoning as {@link FRAME_K}, and the same stakes. A rename of
 * `approvalId` or `capabilityId` would not make the driver fail loudly — it would
 * make it match nothing, decide nothing, and produce a red that reads
 * "the harness never decided a … approval, so the gate did not ask". That
 * sentence points a reader straight at the tier gate, which would be working
 * perfectly. Misdiagnosable reds are worse than crashes, and this harness has
 * already paid for one round of them.
 *
 * The `satisfies` costs nothing at runtime and still tolerates FIELD ADDITIONS
 * upstream, which is what a lenient structural read was really buying; only a
 * rename or removal breaks the build.
 */
const PENDING_K = {
  approvalId: 'approvalId',
  capabilityId: 'capabilityId',
  tier: 'tier',
} satisfies Record<string, keyof PendingApproval>;

/**
 * A pending approval as the driver probes it off the JSON body.
 *
 * Deliberately `unknown`-valued rather than `PendingApproval` itself: the body is
 * parsed JSON from a live server, so every field is genuinely unverified at
 * runtime. The names are what {@link PENDING_K} pins; the types are what the
 * narrowing below establishes.
 */
interface PendingApprovalShape {
  approvalId?: unknown;
  capabilityId?: unknown;
  tier?: unknown;
}

/** The durable session-stream member the runtime's tool prompt arrives as. */
type ApprovalRequiredEvent = Extract<SessionEvent, { type: 'approval_required' }>;

/**
 * The two fields the driver reads off that frame, PINNED to the real durable
 * schema (`@dorkos/shared/session-stream`).
 *
 * A bare string literal here would be invisible to the compiler, and this is
 * precisely the class of drift that has already cost this harness a full round of
 * false reds: the oracles once compared `marketplace_uninstall` while the wire
 * carried `mcp__dorkos__marketplace_uninstall`, and every run reported "the agent
 * never called the tool". The prompt's id is `id`, NOT `toolCallId` — the
 * normalizer renames it on the way onto the durable stream — so a driver that
 * guessed would answer nothing and every turn would stall exactly as before.
 * Rename either field upstream and this file stops compiling.
 */
const FRAME_K = {
  id: 'id',
  toolName: 'toolName',
} satisfies Record<string, keyof ApprovalRequiredEvent>;

/** The event type name, pinned the same way. */
const APPROVAL_REQUIRED: ApprovalRequiredEvent['type'] = 'approval_required';

/** A durable `approval_required` frame's payload, as it is probed off `SseFrame.data`. */
interface ApprovalRequiredFrameData {
  type?: string;
  /** The prompt's id — what an `approve` answer addresses it by. */
  id?: unknown;
  toolName?: unknown;
}

/** Options for {@link ApprovalDriver}. */
export interface ApprovalDriverOptions {
  /** Base URL of the running harness server. */
  baseUrl: string;
  /** What this case answers, and what it deliberately does not. */
  policy: ApprovalPolicy;
  /**
   * Captures state immediately BEFORE a capability decision is POSTed, stored on
   * the decision record. This is what lets a "granted" case prove the action had
   * not happened while the approval was still undecided.
   */
  probe?: () => Promise<unknown>;
  /** Poll interval for pending capability approvals. Defaults to 300ms. */
  pollIntervalMs?: number;
}

/**
 * Answers the approval prompts a driven turn parks on, within the scope its
 * policy allows. See the module TSDoc.
 */
export class ApprovalDriver {
  /** Everything answered, ignored, or failed — handed to the oracles. */
  private readonly entries: ApprovalDriverLog = emptyApprovalLog();

  /** Tool-permission prompts already answered, so a re-parsed frame is not re-answered. */
  private readonly answeredToolCalls = new Set<string>();

  /** Capability approvals already seen, decided or deliberately ignored. */
  private readonly seenApprovals = new Set<string>();

  /** Connection requests already answered (`runner/interaction-answers.ts`). */
  private readonly answeredRequests = new Set<string>();

  /** Question cards already answered, so a re-parsed frame is not re-answered. */
  private readonly answeredQuestions = new Set<string>();

  /** In-flight work `stop()` must await, so a decision is never abandoned mid-POST. */
  private readonly inFlight = new Set<Promise<void>>();

  /** The pending-approvals poll timer, while the driver is running. */
  private pollTimer?: ReturnType<typeof setTimeout>;

  /**
   * False before {@link start} and once {@link stop} has been called.
   *
   * It gates {@link observe} and the poll loop — the two places new work is
   * DISCOVERED — and deliberately not the POSTs themselves. A decision already
   * chosen must complete and be recorded even if the turn ends underneath it;
   * that is why {@link stop} awaits rather than cancels. So this stops the driver
   * taking on anything new; it does not abort a request in flight.
   */
  private running = false;

  /**
   * Build a driver over a running harness server.
   *
   * @param options - See {@link ApprovalDriverOptions}.
   */
  constructor(private readonly options: ApprovalDriverOptions) {}

  /** Everything the driver did, for the oracles and the transcript. */
  get log(): ApprovalDriverLog {
    return this.entries;
  }

  /**
   * Begin polling for capability approvals. Idempotent.
   *
   * Tool-permission prompts need no start: they arrive through {@link observe}
   * from the drive loop's own stream.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    const { capability, connectionRequests } = this.options.policy;
    if (capability || connectionRequests) this.schedulePoll();
  }

  /**
   * Stop polling and wait for every POST already in flight.
   *
   * Awaiting matters: a grant sent in the last moments of a turn must be recorded
   * before the oracles read the log, or a case would fail on evidence the driver
   * was still writing.
   */
  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    // Drain repeatedly: awaiting a POST can enqueue nothing new here, but a poll
    // that was mid-flight when `running` flipped may still add its decision.
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  /**
   * Answer any NEW runtime tool-permission prompt in the collected frames.
   *
   * Called from the drive loop's `onFrames` with the cumulative frame list, so it
   * dedupes on `toolCallId` — the same prompt is re-parsed out of the raw buffer
   * on every chunk that arrives.
   *
   * @param frames - Every frame collected so far.
   * @param sessionId - The session id the frames are arriving on (a mid-turn
   *   remap moves collection, and the approve route is addressed by session).
   */
  observe(frames: SseFrame[], sessionId: string): void {
    if (!this.running) return;
    for (const frame of frames) {
      const data = frame.data as ApprovalRequiredFrameData | undefined;
      if (frame.event !== APPROVAL_REQUIRED && data?.type !== APPROVAL_REQUIRED) continue;
      const rawId = data?.[FRAME_K.id];
      const toolCallId = typeof rawId === 'string' && rawId !== '' ? rawId : undefined;
      if (!toolCallId || this.answeredToolCalls.has(toolCallId)) continue;
      this.answeredToolCalls.add(toolCallId);
      const rawToolName = data?.[FRAME_K.toolName];
      const toolName = typeof rawToolName === 'string' ? rawToolName : '';
      this.track(this.answerToolPermission(sessionId, toolCallId, toolName));
    }
    this.answerQuestions(frames, sessionId);
  }

  /** Answer any NEW question card, when the policy says to (see `interaction-answers.ts`). */
  private answerQuestions(frames: SseFrame[], sessionId: string): void {
    const text = this.options.policy.answerQuestions;
    if (text === undefined) return;
    for (const card of questionCards(frames)) {
      if (this.answeredQuestions.has(card.toolCallId)) continue;
      this.answeredQuestions.add(card.toolCallId);
      this.track(
        answerQuestionCard(this.options.baseUrl, sessionId, card, text).then(
          ({ record, error }) => {
            if (record) this.entries.questions.push(record);
            if (error) this.entries.errors.push(error);
          }
        )
      );
    }
  }

  /**
   * POST the allow/deny for one runtime tool-permission prompt.
   *
   * Deny is the DEFAULT, not a fallback: a governance case has to refuse an agent
   * that gives up on the gated MCP tool and reaches for `Bash` instead, and a
   * prompt left unanswered would stall the turn for ten minutes rather than
   * refusing it in milliseconds.
   */
  private async answerToolPermission(
    sessionId: string,
    toolCallId: string,
    toolName: string
  ): Promise<void> {
    const allowed = this.options.policy.allowTools.some((name) => toolNameMatches(toolName, name));
    const answer = allowed ? 'allow' : 'deny';
    try {
      const res = await fetch(
        `${this.options.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/answers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: allowed ? 'approve' : 'deny', toolCallId }),
        }
      );
      this.entries.toolPermissions.push({
        toolCallId,
        toolName,
        answer,
        answeredAt: new Date().toISOString(),
        status: res.status,
      });
      if (!res.ok) {
        this.entries.errors.push(
          `${answer} for tool prompt ${toolCallId} (${toolName || 'unnamed'}) returned ${res.status}`
        );
      }
    } catch (err) {
      this.entries.errors.push(
        `${answer} for tool prompt ${toolCallId} (${toolName || 'unnamed'}) failed: ${message(err)}`
      );
    }
  }

  /** Queue the next pending-approvals poll, unless the driver has stopped. */
  private schedulePoll(): void {
    if (!this.running) return;
    this.pollTimer = setTimeout(() => {
      this.track(
        Promise.all([this.pollPendingApprovals(), this.pollConnectionRequests()]).then(() =>
          this.schedulePoll()
        )
      );
    }, this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  }

  /**
   * Read the pending approvals once and decide the one this case is about.
   *
   * Everything else is recorded as `ignored` and left pending. That asymmetry is
   * the scoping guarantee: the "denied" case cannot silently inherit a yes, and a
   * capability the case never mentioned cannot be waved through by accident.
   */
  private async pollPendingApprovals(): Promise<void> {
    const target = this.options.policy.capability;
    if (!target || !this.running) return;
    const pending: PendingApprovalShape[] = [];
    try {
      // The list comes a page at a time, oldest first (DOR-4982): read every
      // page, or the newest card (the one this case waits on) is the one missed.
      let cursor: string | null = null;
      do {
        const query = `limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const res = await fetch(`${this.options.baseUrl}/api/approvals/pending?${query}`);
        if (!res.ok) {
          this.entries.errors.push(`GET /api/approvals/pending returned ${res.status}`);
          return;
        }
        const body = (await res.json()) as { approvals?: unknown; nextCursor?: unknown };
        if (Array.isArray(body.approvals))
          pending.push(...(body.approvals as PendingApprovalShape[]));
        const next = typeof body.nextCursor === 'string' ? body.nextCursor : null;
        cursor = next !== cursor ? next : null;
      } while (cursor);
    } catch (err) {
      this.entries.errors.push(`GET /api/approvals/pending failed: ${message(err)}`);
      return;
    }

    for (const approval of pending) {
      const rawId = approval[PENDING_K.approvalId];
      const approvalId = typeof rawId === 'string' && rawId !== '' ? rawId : undefined;
      const rawCapabilityId = approval[PENDING_K.capabilityId];
      const capabilityId = typeof rawCapabilityId === 'string' ? rawCapabilityId : undefined;
      if (!approvalId || this.seenApprovals.has(approvalId)) continue;
      this.seenApprovals.add(approvalId);
      if (capabilityId !== target.capabilityId) {
        this.entries.ignored.push({ approvalId, capabilityId: capabilityId ?? '' });
        continue;
      }
      const tier = approval[PENDING_K.tier];
      await this.decide(approvalId, capabilityId, String(tier ?? ''), target.decision);
    }
  }

  /** Deny every held connection request once, when the policy says to. */
  private async pollConnectionRequests(): Promise<void> {
    if (this.options.policy.connectionRequests !== 'deny' || !this.running) return;
    const { records, errors } = await denyPendingConnectionRequests(
      this.options.baseUrl,
      this.answeredRequests
    );
    this.entries.connectionRequests.push(...records);
    this.entries.errors.push(...errors);
  }

  /**
   * POST one grant or deny, capturing the case's probe first.
   *
   * The probe runs BEFORE the POST and its result is stored on the record, so an
   * oracle can assert what was true at the moment consent was given rather than
   * only what is true once everything has settled.
   *
   * No `X-DorkOS-Agent` and no `X-DorkOS-Approval` header, deliberately — see the
   * module TSDoc on why that is what makes this a legitimate decision rather than
   * a bypass.
   */
  private async decide(
    approvalId: string,
    capabilityId: string,
    tier: string,
    decision: 'grant' | 'deny'
  ): Promise<void> {
    let probe: unknown;
    if (this.options.probe) {
      try {
        probe = await this.options.probe();
      } catch (err) {
        this.entries.errors.push(`probe before deciding ${approvalId} failed: ${message(err)}`);
      }
    }
    try {
      const res = await fetch(
        `${this.options.baseUrl}/api/approvals/${encodeURIComponent(approvalId)}/decision`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer: decision === 'grant' ? 'once' : 'deny' }),
        }
      );
      this.entries.decisions.push({
        approvalId,
        capabilityId,
        tier,
        decision: decision === 'grant' ? 'granted' : 'denied',
        decidedAt: new Date().toISOString(),
        status: res.status,
        ...(probe !== undefined ? { probe } : {}),
      });
      if (!res.ok) {
        this.entries.errors.push(`${decision} of approval ${approvalId} returned ${res.status}`);
      }
    } catch (err) {
      this.entries.errors.push(`${decision} of approval ${approvalId} failed: ${message(err)}`);
    }
  }

  /** Register a promise `stop()` must await, and keep its rejection from escaping. */
  private track(work: Promise<void>): void {
    const tracked = work
      .catch((err: unknown) => {
        this.entries.errors.push(`approval driver task failed: ${message(err)}`);
      })
      .finally(() => {
        this.inFlight.delete(tracked);
      });
    this.inFlight.add(tracked);
  }
}

/** One-line description of an unknown thrown value. */
function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Raised by {@link unansweredPromptWatcher} the moment a turn parks on a
 * permission prompt its case has nobody to answer.
 *
 * A distinct class so the diagnosis survives the trip out through the drive
 * loop's observer seam, which reports whatever an observer throws.
 */
export class UnansweredApprovalPromptError extends Error {
  /**
   * Build the error naming the tool whose prompt nothing was going to answer.
   *
   * @param toolName - The prompted tool, as the durable frame carried it.
   */
  constructor(readonly toolName: string) {
    super(
      `The turn asked permission to run "${toolName}" and this case has no approvalPolicy, so ` +
        'nothing was going to answer it. Give the case an approvalPolicy naming the tools it ' +
        'legitimately needs (everything else is denied); see ApprovalPolicy in types.ts and the ' +
        '"Adding a case" section of the evals README.'
    );
    this.name = 'UnansweredApprovalPromptError';
  }
}

/**
 * The frame observer a case with NO {@link ApprovalPolicy} runs instead of a
 * driver: it fails the eval the instant a prompt arrives that nothing will
 * answer.
 *
 * WHY A WATCHER RATHER THAN A REGISTRATION-TIME RULE. Whether a case drives a
 * tool is not knowable from its definition — it depends on what the model
 * reaches for — so a static "credentialed cases must declare a policy" check
 * would refuse cases that are genuinely read-only AND would still miss a case
 * whose model surprises it. The property that actually matters is observable and
 * exact: a prompt arrived and nobody was listening. This asserts THAT.
 *
 * WHY NOT A DEFAULT POLICY. An implicit allowlist would be a blanket yes nobody
 * wrote down, and the governance suite's whole argument is that a case must name
 * what it consents to. An implicit deny-all would keep turns moving while
 * quietly running a weaker test than the case's author believed — which is how
 * three `core` cases spent 90 seconds each, twice, producing nothing (measured
 * 2026-09-12: `agent-self-edit`, `activity-read` and `config-toggle` were
 * exactly the three cases with no policy, and exactly the three that timed out).
 *
 * ## IT FIRES ON EXACTLY THE FRAMES THE DRIVER WOULD HAVE ANSWERED
 *
 * The two read the same fields through the same {@link FRAME_K} pin and apply
 * the same narrowing — a prompt needs BOTH a `toolCallId` and a tool name — so
 * they are the two halves of one rule: with a policy the prompt is answered,
 * without one it fails the case. Anything looser would be a different rule
 * wearing the same name, and the difference would show up as a case failing on
 * something the driver could never have answered anyway.
 *
 * That narrowing is not decoration. `approval_required` is the RUNTIME's
 * per-tool permission prompt and always names one; a frame carrying the type
 * and no tool is not a prompt this harness can answer or a case can write a
 * policy for, so it is ignored rather than turned into a red nobody can act on.
 * The capability tier gate's own ask is a DIFFERENT event
 * (`capability_approval_required`) and never reaches here — which is what keeps
 * a governance case, whose whole subject is an ask, from tripping a guard about
 * unanswered ones. All three of those declare policies today; keep it that way.
 *
 * A prompt seen once is enough. The drive loop re-parses the whole buffer on
 * every chunk, so this throws on the first parse that contains one and never
 * needs to dedupe.
 *
 * @returns An `onFrames` observer for {@link OpenStreamOptions.onFrames}.
 * @throws {UnansweredApprovalPromptError} On the first answerable permission prompt.
 */
export function unansweredPromptWatcher(): (frames: SseFrame[]) => void {
  return (frames) => {
    for (const frame of frames) {
      const data = frame.data as ApprovalRequiredFrameData | undefined;
      if (frame.event !== APPROVAL_REQUIRED && data?.type !== APPROVAL_REQUIRED) continue;
      // The same two fields, read the same way, as `ApprovalDriver.observe`.
      const rawId = data?.[FRAME_K.id];
      if (typeof rawId !== 'string' || rawId === '') continue;
      const rawToolName = data?.[FRAME_K.toolName];
      if (typeof rawToolName !== 'string' || rawToolName === '') continue;
      throw new UnansweredApprovalPromptError(rawToolName);
    }
  };
}
