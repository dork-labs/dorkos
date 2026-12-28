/**
 * Turn capability invocations by an identified agent into Activity events
 * (spec `agent-trust` §3.1).
 *
 * The Activity feed already models a non-human actor — `actorType: 'agent'`
 * with an `actorId` — but nothing populated it for the agent-operator surface,
 * so an agent driving DorkOS through `dorkos call` or the `/mcp` tools left no
 * trace of WHO acted. This observer closes that gap at the registry's single
 * invocation choke point, so every surface gains attribution at once.
 *
 * ## Identified invocations, plus every destructive one
 *
 * For `observe` and `act` capabilities the observer fires only when a request
 * resolved an agent identity. An unattributed call — the human operator in the
 * cockpit, an external MCP client with no token — writes nothing, so the
 * absent-token path stays exactly as it was before identity existed (spec §3.1).
 * Attribution is the feature; logging every anonymous read would be a different,
 * noisier one.
 *
 * A `destructive` invocation is always recorded, identified or not, under
 * `actorType: 'system'` when DorkOS does not know who asked. The tier gate does
 * not audit calls it ALLOWS (it defers to this observer), so an anonymous
 * destructive call used to leave a "waiting for approval" line and then nothing at
 * all about the irreversible thing that ran. An unidentified caller completing
 * something irreversible is the single most important line in this feed.
 *
 * The one exception is a person at a capability that answers people and agents
 * differently (`caller-split/side.ts`). The server proved who asked, so their
 * own uninstall is no unidentified call: it is the audit log's, like any change
 * a person makes.
 *
 * ## An unidentified change goes to the audit log, not the feed
 *
 * The registry now reports every non-read call, identified or not (spec
 * `audit-trail` PR2). An unidentified `act` call — the person in the app, an
 * external MCP client with no token — is recorded in the audit log directly,
 * under the request's actor, and NOT in the Activity feed, which stays exactly
 * as it was. The feed is the summary people scroll; the audit log is the
 * complete record, and with trusted-by-default an anonymous change is the
 * common case.
 *
 * ## A request is not a failure
 *
 * The request tool (`request_permission`, a capability that forwards an
 * approval) hands on the gate's refusal for the action it asked about: that is
 * how a card, or a request held back by its limits, reaches the agent. Neither
 * is a failure, so each is recorded as what happened: `capability.asked` when a
 * card went to a person, and `capability.request_refused` when DorkOS turned the
 * request down itself, naming why. Only a real error is `capability.failed`.
 *
 * ## A tool that kept its audit name
 *
 * A capability that declares an `auditAction` is a tool that moved here from
 * the hand-registered tool gate (gone since C9b), whose rows people may
 * already filter on. It is recorded the way that gate recorded it, and only
 * that way: one audit row per `act` or `destructive` call under that name, as
 * the calling agent, and no Activity row; a read records nothing
 * ({@link recordUnderAuditAction}).
 *
 * ## A failure is recorded by its code
 *
 * A failed row says which refusal it was, or what kind of error, never the
 * error's own message ({@link errorCodeOf}). The caller still gets the message.
 *
 * @module services/core/agent-identity/capability-attribution
 */
import type { ActivityService } from '../../record/activity/activity-service.js';
import { activityActorForIdentity } from '../../record/activity/activity-actor.js';
import { auditTrail, recordAudit, runAsAgent } from '../../record/audit/audit-trail.js';
import type {
  CapabilityDefinition,
  CapabilityHandlerContext,
  CapabilityInvocationObserver,
} from '../capabilities/index.js';
// The class straight from its file, not the barrel: the barrel's value graph
// (the registry and every declaration) would otherwise join the computer side's
// import closure through this file (scripts/computer-closure).
import { CapabilityGateRefusal } from '../capabilities/tier-enforcement.js';

/** Why DorkOS turned a request down itself, as the feed says it. */
const REQUEST_REFUSED_BECAUSE: Record<string, string> = {
  request_pending: 'it already has a request waiting in that area',
  recently_denied: 'the answer to the same request was no less than a day ago',
  request_limit: 'it has already asked five times this hour',
};

/** One short word, as a refusal’s code and an error’s class name are, and prose or a path is not. */
const CODE_WORD = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/**
 * What a failed row says went wrong: the error's own code when it has one (on the
 * error, or on the payload a `CapabilityToolError` carries), else its class.
 *
 * @param error - What the handler threw.
 */
function errorCodeOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const { code, payload } = error as { code?: unknown; payload?: { code?: unknown } | null };
  const word = [code, payload?.code, error.name].find(
    (value) => typeof value === 'string' && CODE_WORD.test(value)
  );
  return typeof word === 'string' ? word : 'unknown';
}

/** What an invocation came to, for the feed. */
interface AttributedOutcome {
  eventType: string;
  summary: string;
  metadata: Record<string, unknown>;
}

/**
 * Read a gate refusal the request tool passed on, or `undefined` for anything
 * else (see "A request is not a failure" in the module TSDoc).
 *
 * @param capability - The capability that threw.
 * @param error - What it threw.
 * @param label - Who asked, as the feed names them.
 */
function requestOutcome(
  capability: CapabilityDefinition,
  error: unknown,
  label: string
): AttributedOutcome | undefined {
  if (!capability.forwardsApproval || !(error instanceof CapabilityGateRefusal)) return undefined;
  const { decision } = error;
  const payload = decision.payload;
  const target = payload.capabilityTitle;
  const facts = { requestedCapabilityId: payload.capabilityId, reason: payload.reason };
  if (decision.outcome === 'approval_required') {
    return {
      eventType: 'capability.asked',
      summary: `${label} asked to be allowed to run ${target}`,
      metadata: { ...facts, approvalId: decision.payload.approvalId },
    };
  }
  const because = REQUEST_REFUSED_BECAUSE[payload.reason];
  return {
    eventType: 'capability.request_refused',
    summary: because
      ? `${label} asked to be allowed to run ${target}, and was not asked again because ${because}`
      : `${label} asked to be allowed to run ${target}, and DorkOS refused: ${payload.message}`,
    metadata: facts,
  };
}

/**
 * The machine tag on a person's read past an area Blocked for agents (DOR-4978).
 *
 * @internal Exported for testing.
 */
export const PERSON_READ_ACTION = 'capability.rest_proof_read';

/**
 * What the audit row says about why that read ran, for a person reading the log.
 *
 * @internal Exported for testing.
 */
export const PERSON_READ_REASON = 'Your own read in the app, past an area blocked for agents';

/**
 * How long one person's repeated read of one thing, from one sign-in or device, is one row.
 *
 * @internal Exported for testing.
 */
export const PERSON_READ_WINDOW_MS = 10 * 60 * 1000;

/**
 * How many open windows the recorder remembers; past this, the oldest is forgotten.
 *
 * @internal Exported for testing.
 */
export const PERSON_READ_MAX_WINDOWS = 1000;

/**
 * Record a person's reads past an area Blocked for agents, at most one row per
 * person, sign-in or address, and capability in each
 * {@link PERSON_READ_WINDOW_MS} (the app polls). The first read in a window is
 * always written, and a read that failed is always written: only successful
 * reads are grouped. At most {@link PERSON_READ_MAX_WINDOWS} windows are kept;
 * forgetting one only writes one more row.
 *
 * @returns The recorder; it keeps the open windows in memory.
 * @internal Exported for testing.
 */
export function personReadRecorder(): (
  capability: CapabilityDefinition,
  context: CapabilityHandlerContext,
  ok: boolean,
  readGroup: string | undefined
) => void {
  // Oldest first: a window is deleted and set again when it reopens.
  const opened = new Map<string, number>();
  return (capability, context, ok, readGroup) => {
    const now = Date.now();
    if (ok) {
      // With login off there is no signed-in person, so the person part is
      // empty and the sign-in or address alone tells readers apart.
      const key = [context.userId ?? '', readGroup ?? '', capability.id].join('|');
      const since = opened.get(key);
      if (since !== undefined && now - since < PERSON_READ_WINDOW_MS) return;
      opened.delete(key);
      opened.set(key, now);
      for (const [other, at] of opened) {
        if (opened.size <= PERSON_READ_MAX_WINDOWS && now - at < PERSON_READ_WINDOW_MS) break;
        opened.delete(other);
      }
    }
    recordAudit({
      ...outsideMark(context),
      action: PERSON_READ_ACTION,
      operation: 'access',
      target: { type: 'capability', id: capability.id, name: capability.title },
      outcome: ok ? 'ok' : 'failed',
      reason: PERSON_READ_REASON,
      summary: ok
        ? `Read ${capability.title}, which agents are blocked from`
        : `Tried to read ${capability.title}, which agents are blocked from, and it failed`,
    });
  };
}

/**
 * Record one call of a capability with an `auditAction`, as the hand-registered
 * tool gate recorded its tools (gone since C9b): the
 * action name, `remove` for a destructive call and `execute` otherwise, what it
 * acted on, the approval a person spent, and the error's code when it threw. It runs as
 * the calling agent, or as an unidentified one in session, exactly as the
 * handler did.
 *
 * @param capability - The capability that ran.
 * @param auditAction - The name it records under.
 * @param context - The context the handler was invoked with.
 * @param ok - Whether the handler completed without throwing.
 * @param error - What the handler threw, when it did.
 */
function recordUnderAuditAction(
  capability: CapabilityDefinition,
  auditAction: string,
  context: CapabilityHandlerContext,
  ok: boolean,
  error: unknown
): void {
  if (capability.tier === 'observe') return;
  const { subject, approval } = context;
  runAsAgent(
    context.identity,
    context.sessionId,
    () =>
      recordAudit({
        ...outsideMark(context),
        action: auditAction,
        operation: capability.tier === 'destructive' ? 'remove' : 'execute',
        target: subject ? { type: subject.kind, id: subject.id, name: subject.label } : null,
        outcome: ok ? 'ok' : 'failed',
        ...(ok || error === undefined ? {} : { error: errorCodeOf(error) }),
        ...(approval?.via === 'approval' ? { links: { approvalId: approval.approvalId } } : {}),
        summary: `${ok ? 'Ran' : 'Tried to run'} ${capability.title}${
          subject ? ` on ${subject.label}` : ''
        }`,
      }),
    { inSession: context.mcpServer === 'in-session' }
  );
}

/**
 * The audit row's member mark for a call (spec `member-checks` §7.2): `'outside'` when
 * the member gate passed on a caller the directory made no member of, read only from
 * the gate's server-made `context.member`, never from input; nothing for a member.
 *
 * @param context - The context the handler was invoked with.
 */
function outsideMark(context: CapabilityHandlerContext): { member?: 'outside' } {
  return context.member === 'outside' ? { member: 'outside' } : {};
}

/**
 * Build the {@link CapabilityInvocationObserver} that records agent-attributed
 * capability invocations in the Activity feed.
 *
 * `emit` is fire-and-forget and never throws, so the returned observer is safe
 * to call on both the success and failure paths of an invocation.
 *
 * @param activityService - The Activity feed writer.
 * @returns An observer to hand to `composeRegistry`.
 */
export function createCapabilityAttributionObserver(
  activityService: ActivityService
): CapabilityInvocationObserver {
  const recordPersonRead = personReadRecorder();
  return ({ capability, context, ok, error, readGroup }) => {
    // An agent-shell door is a pass-through (DOR-5645): the real call it makes is recorded once,
    // as its own, so the door itself writes nothing, and its card is never read as a request.
    if (capability.surfaces.http?.callerBar === 'agent-shell') return;
    // A tool that kept its hand-gate audit name is recorded only as that gate did.
    const { auditAction } = capability;
    if (auditAction !== undefined && !context.personRead) {
      return recordUnderAuditAction(capability, auditAction, context, ok, error);
    }
    const identity = context.identity;
    // An anonymous ordinary change is the audit log's alone; an anonymous
    // irreversible action is also the feed's (see the module TSDoc), unless the
    // server proved it was a person (`callerSplit`): the audit log names them.
    // The registry reports no anonymous read but the one below.
    const byPerson = context.callerSplit?.side === 'person';
    if (!identity && (capability.tier !== 'destructive' || byPerson)) {
      // The person's own read past an area Blocked for agents is the one read
      // reported (DOR-4978): recorded as the request's person, from its proof.
      if (context.personRead) return recordPersonRead(capability, context, ok, readGroup);
      if (capability.tier === 'observe') return;
      // In session, the scope around this observer is the person whose message
      // started the turn, and an in-session call with no identity is still an
      // agent's: name it unidentified, the same as the call ran under.
      // A program with a key needs no naming here: the gate verified its key,
      // so the request's own scope is that program (DOR-5313).
      const actor =
        context.mcpServer === 'in-session'
          ? auditTrail()?.accounts.unidentified('Unidentified caller')
          : undefined;
      recordAudit({
        ...outsideMark(context),
        ...(actor ? { actor } : {}),
        action: ok ? 'capability.invoked' : 'capability.failed',
        operation: 'execute',
        target: { type: 'capability', id: capability.id, name: capability.title },
        outcome: ok ? 'ok' : 'failed',
        ...(ok || error === undefined ? {} : { error: errorCodeOf(error) }),
        ...(context.approval?.via === 'approval'
          ? { links: { approvalId: context.approval.approvalId } }
          : {}),
        summary: ok ? `Ran ${capability.title}` : `Tried to run ${capability.title} and it failed`,
      });
      return;
    }

    // One naming of an actor, shared with the gate audit and the extension write
    // routes: an agent by its name and path, and an unidentified caller as
    // `system` rather than a nameless agent, because the feed must not imply
    // DorkOS knows who acted when it does not.
    const actor = activityActorForIdentity(identity);
    const label = actor.actorLabel;
    const request = ok ? undefined : requestOutcome(capability, error, label);

    void activityService.emit({
      ...actor,
      ...(context.member === 'outside' ? { auditMember: 'outside' as const } : {}),
      category: 'agent',
      eventType: request?.eventType ?? (ok ? 'capability.invoked' : 'capability.failed'),
      resourceType: 'capability',
      resourceId: capability.id,
      resourceLabel: capability.title,
      summary:
        request?.summary ??
        (ok
          ? `${label} ran ${capability.title}`
          : `${label} tried to run ${capability.title} and it failed`),
      metadata: {
        capabilityId: capability.id,
        tier: capability.tier,
        ...request?.metadata,
        // Which of the two proofs of consent allowed the call, never just "there
        // was one". A person deciding this exact action and a setting they made
        // earlier are different facts, and a feed that flattened them could not
        // answer the question an Always allow creates: what ran while nobody was
        // being asked.
        ...(context.approval?.via === 'approval'
          ? { approvalId: context.approval.approvalId }
          : {}),
        // The second proof: the action's permission is set to Allowed, so it ran
        // without a card. The source names the layer a person set it at (spec
        // `agent-permissions` D6).
        ...(context.approval?.via === 'permission'
          ? { permissionSource: context.approval.source }
          : {}),
      },
    });
  };
}
