/**
 * Approvals routes (spec `agent-trust` §3.3).
 *
 * The app's side of the approval primitive: list what is waiting, then say
 * yes or no.
 *
 * - `GET /api/approvals/pending` — approvals still waiting on a person, a page at a time
 * - `GET /api/approvals/:id/full-detail` — the full list behind a pending
 *   Marketplace summary card (DOR-3070), as readable as the card itself
 * - `POST /api/approvals/:id/decision` — `{ answer: 'once' | 'always' }` allows
 *   the requested action; `{ answer: 'deny', reason? }` refuses it
 * - `POST /api/approvals/:id/dismiss-suggestion` — "Not now" on the card's
 *   Always allow suggestion, for that agent and action for good
 *
 * Decisions are made by approval id, never by token: the person deciding should
 * not have to hold the requester's secret, and no response here ever returns
 * token material.
 *
 * ## Deciding needs proof of a person, not the absence of proof of a machine
 *
 * Who may decide is `resolveDecisionAuthority` in
 * `services/core/approvals/decision-authority.ts`, and its module TSDoc is the
 * honest statement of what that guarantees under each posture — including what it
 * cannot guarantee when local login is off. Read it before changing anything here:
 * the earlier version of this file refused a caller that PRESENTED an agent
 * identity and let every other caller through, which made a bare `curl` with no
 * headers a complete self-approval bypass.
 *
 * Every recorded decision is written to the Activity feed with the posture it was
 * made under, so a "yes" that nobody clicked in the app still leaves a trace.
 *
 * ## Under login, deciding needs a session cookie (DOR-474)
 *
 * `resolveDecisionAuthority` alone was not enough, and the residual it named is
 * the one this route now closes. The session gate accepts a per-user API key as the
 * same identity a browser session proves, and the key is in an agent's hands
 * LEGITIMATELY — `packages/cli/src/lib/api-client.ts` reads it from
 * `DORKOS_API_KEY` or `<dork home>/api-key`, and without it a Codex or OpenCode
 * agent cannot reach the operator surface at all when login is on. So an agent
 * that asked for a destructive capability, got the 202 with the approval id, and
 * then called this route with its key while omitting both headers cleared every
 * refusal and approved its own work. The two header checks could not help: both
 * read headers the caller chose to send. The credential check could not help
 * either: it asked whether a credential was present, never what kind.
 *
 * So `POST /:id/decision` runs
 * `requireOperatorCookieUnderLogin` as a second bar (`approval-person-bars.ts`), and every API key is
 * refused at both. **Deny is guarded for the same reason as grant, not as a
 * symmetry**: an agent that can deny can suppress a person's decision and bury
 * the card that would have told them.
 *
 * Reading (`GET /pending`) is deliberately open: a pending card is meant to be
 * agent-readable, and it carries no token material and no agent path.
 *
 * **Login off is unchanged, and that is deliberate rather than overlooked.**
 * `requireOperatorCookieUnderLogin` allows in that posture because there is no
 * cookie for anyone to present, and login off is the default. A credential-free
 * caller with shell access is indistinguishable from the app there, so this
 * bar contributes nothing and does not pretend to. Turning on Require login is
 * what closes it, exactly as `decision-authority.ts` says.
 *
 * Transport auth is the session gate on the `/api` chain (`http/api-chain.ts`) —
 * every `/api/*` path inherits it, so these routes need no gate of their own; the
 * authority check below is a second, independent one.
 *
 * ## Three answers, and each one is audited (spec `agent-permissions` D7, D14)
 *
 * A yes is `{ answer: 'once' | 'always' }`. `once` allows this call.
 * `always` also sets this action to Allowed for the agent that asked, through
 * the same permission service Settings writes through, BEFORE the approval is
 * granted: granting is what wakes the held call, so the resumed call and the
 * new setting agree. `always` is refused (409 `ALWAYS_NOT_OFFERED`) on the same
 * three rules the card's `alwaysOffered` is computed from — DorkOS does not know
 * which agent asked, the action has no area, or its area is never Allowed — and
 * the refusal comes before anything is granted. Hiding the button is not the
 * check; this is.
 *
 * Every answer, deny included, writes exactly one `permission.answered` Activity
 * event in the `permissions` category, labelled by the honesty rule: with login
 * off it is "Someone on this computer", never "You". An Always allow also writes
 * the `permission.changed` event for the setting it created.
 *
 * The setting is written, then the approval is granted, as two steps. The
 * route checks the approval is still open before writing, so only a second
 * answer to the same card (a Deny, or the window closing) landing in the gap
 * between the two can refuse this call's yes after the setting is saved. When
 * that happens the route puts the setting back as it was, through the same
 * service with `surface: 'undo'` and the approval's id, so the history shows
 * both the write and its reversal and no Always allow outlives a card that was
 * not answered yes. The reversal is a compare-and-set: a key goes back only
 * while it still holds what this write put there, so it never undoes a change
 * somebody made in the gap. And two Always allows for the same agent and
 * action run one after the other rather than side by side, so they can never
 * both read "not set", both write, and have the loser's reversal take back the
 * winner's setting. Only a failure of the reversal itself can leave the
 * setting behind; it is logged, and the person is told to check the agent's
 * Permissions page.
 *
 * @module routes/approvals
 */
import { decisionFailureProblem, decisionFailureResponse } from './approval-decision-response.js';
import { registerHookReviewRoutes } from './hook-review-routes.js';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  ApprovalDecisionBodySchema,
  approvalRequesterLabel,
  type ApprovalAnswer,
} from '@dorkos/shared/approval-schemas';
import {
  PERMISSION_ANSWERED_EVENT,
  PERMISSION_SUGGESTION_DISMISSED_EVENT,
  type PermissionAnswer,
  type PermissionAnsweredMetadata,
  type PermissionChange,
  type PermissionState,
  type PermissionSuggestionDismissedMetadata,
} from '@dorkos/shared/permissions';
import type {
  ApprovalAnswerScope,
  ApprovalDecisionFailure,
  ApprovalService,
} from '../services/core/approvals/index.js';
import type {
  DecisionAuthorityResult,
  LoginEnabledLookup,
} from '../services/core/approvals/index.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import {
  decisionAuthority,
  decisionRefusalProblem,
  requirePersonToDecide,
} from './approval-person-bars.js';
import {
  PermissionError,
  type PermissionAgentRef,
  type PermissionService,
  type PermissionWriter,
} from '../services/core/permissions/index.js';
import { permissionProblemBody, writerForPosture } from './permissions.js';
import { isProblem, type Problem } from '@dorkos/shared/problem';
import { logger } from '../lib/logger.js';
import { answerPage } from '../lib/paging/hand-route-page.js';
import { oldestFirstKey } from '../lib/paging/keyset-page.js';
import { projectsOfFolders } from '../services/projects/project-registry.js';
import type { ApiEnv } from '../http/api-chain.js';
import {
  problem,
  problemBody,
  readJsonBody,
  sendProblem,
  validationProblem,
} from '@dorkos/http-kit';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import { operatorAudience } from '../services/notifications/notification-entitlement.js';
import { networkTurnHeld } from '../services/core/auth/sessions/network-turn-ceiling.js';
import { NETWORK_DENY_REASON_REFUSAL } from './session-answer-network.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { refusePaidRunAnswer } from './approval-spend-guard.js';
import { deskGoesOnWithoutSheet, holdForStepUp } from './step-up-guard.js';
import { cardDecisionEffect } from '../services/core/approvals/model/runtime-tool-asks.js';
import { CHANGE_PERMISSION_ID } from '../services/core/permissions/permission-capabilities.js';
import {
  CONFIG_PATCH_CAPABILITY,
  configPatchCardTouchesFrontDoor,
} from '../services/core/approvals/model/front-door-cards.js';
import {
  grantsPower,
  refuseApprovalYesFromNetwork,
} from '../services/core/approvals/model/approval-answer-policy.js';
import type { StepUpCommitResult } from '../services/core/auth/step-up/step-up-holds.js';
import {
  discardAgentRaise,
  grantAgentRaise,
  isAgentRaiseCard,
} from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import { remoteAnswerDevice } from '../services/core/auth/sessions/remote-answer-device.js';

/** The decision route's context, so its `id` param is typed as present. */
type DecisionContext = Context<ApiEnv, '/:id/decision'>;

/** Optional collaborators the boot wiring supplies; omitted in unit tests. */
export interface ApprovalsRouterOptions {
  /** Data folder for rebuilding a person-requested hook review. */
  dorkHome?: string;
  /**
   * Activity feed writer. Every answer is recorded with its posture, which is
   * the only mitigation available in the `local-trust` posture: DorkOS cannot
   * prove a person clicked, so it makes sure the click is visible.
   */
  activity?: Pick<ActivityService, 'emit'>;
  /**
   * The one permission write owner, which an Always allow writes through and
   * which names the agent that asked. Omitted in boots without it, where
   * `answer: 'always'` is refused rather than silently answered once.
   */
  permissions?: Pick<PermissionService, 'setAgent' | 'agentByPath'>;
  /**
   * Whether local login is on. Defaults to the live user config; injected in
   * tests so both postures are exercised against the real route.
   */
  isLoginEnabled?: LoginEnabledLookup;
  /**
   * Resolves a capability's human-facing title for the answer's audit line.
   * Omitted in boots without a registry, where an unknown id falls back to the
   * hand-registered tool table and then to its own id.
   */
  describeCapability?: (capabilityId: string) => { title: string } | undefined;
  /**
   * The monthly spend limit's check at the tap (DOR-4204 PR 2, spec §4.4):
   * the receipt to answer with when a paid-run card no longer fits the limit,
   * or `null` when it does. Omitted where no limit is wired.
   */
  spending?: { tapRefusal: (approvalId: string) => string | null };
}

/** The sentence a refused `answer: 'always'` carries. */
const ALWAYS_NOT_OFFERED_MESSAGE =
  "Always allow isn't offered for this request. Answer it with Allow or Deny.";

/** The bars' verdict for a caller that cleared them, with who they are. */
type Person = Extract<DecisionAuthorityResult, { allowed: true }> & {
  facts: RequestFacts;
  answeringFrom?: string;
  confirmedWith?: 'password';
};

/**
 * The `/api/approvals` routes.
 *
 * @param approvals - The approval service that owns the token lifecycle.
 * @param options - Boot collaborators; see {@link ApprovalsRouterOptions}.
 * @returns The routes, for `app.route('/api/approvals', …)`.
 */
export function createApprovalsRoutes(
  approvals: ApprovalService,
  options: ApprovalsRouterOptions = {}
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  /**
   * Name the action an approval is about, the way the card names it: the
   * registry title for a capability id or a moved tool's old name, and the id
   * itself when the registry does not know it.
   */
  const titleFor = (capabilityId: string): string =>
    options.describeCapability?.(capabilityId)?.title ?? capabilityId;

  /**
   * Record one answer as exactly one `permission.answered` event (spec
   * `agent-permissions` D14).
   *
   * The actor follows the honesty rule: with login off it is "Someone on this
   * computer", because DorkOS cannot tell the person from any program running
   * as them, and the line says so rather than claiming a "you" nobody proved.
   *
   * `emit` is fire-and-forget and never throws, so this cannot turn a recorded
   * decision into a failed request.
   */
  const auditAnswer = (
    approvalId: string,
    scope: ApprovalAnswerScope,
    answer: PermissionAnswer,
    authority: Person
  ): void => {
    if (!options.activity) return;
    const writer = writerForPosture(authority.posture, authority.facts.user);
    const agent: PermissionAgentRef | undefined = scope.agentPath
      ? options.permissions?.agentByPath(scope.agentPath)
      : undefined;
    const card = approvals.getPending(approvalId);
    const who = writer.attribution === 'signed-in' ? 'You' : writer.actorLabel;
    const agentName = agent
      ? agent.displayName || agent.name
      : (card?.requestedBy ?? 'an unidentified caller');
    const from =
      authority.answeringFrom ??
      (!isAtThisComputer(authority.facts) ? 'another device' : undefined);
    const what = `"${titleFor(scope.capabilityId)}"${card?.subject ? ` on ${card.subject.label}` : ''}`;
    const summary =
      answer === 'deny'
        ? `${who} said no to ${agentName} running ${what}`
        : `${who} allowed ${agentName} to run ${what} ${answer === 'always' ? 'from now on' : 'once'}`;
    const metadata: PermissionAnsweredMetadata = {
      ...(agent ? { agentId: agent.id } : {}),
      ...(scope.agentPath ? { agentPath: scope.agentPath } : {}),
      action: scope.capabilityId,
      area: scope.area,
      answer,
      approvalId,
      blockedRequest: scope.blockedRequest,
      posture: authority.posture,
      ...(card?.requestCode ? { requestCode: card.requestCode } : {}),
      ...(from ? { answeringFrom: from } : {}),
      ...(authority.confirmedWith ? { confirmedWith: authority.confirmedWith } : {}),
    };
    void options.activity.emit({
      actorType: writer.actorType,
      actorLabel: writer.actorLabel,
      ...(writer.actorId ? { actorId: writer.actorId } : {}),
      category: 'permissions',
      eventType: PERMISSION_ANSWERED_EVENT,
      resourceType: agent ? 'agent' : 'approval',
      resourceId: agent?.id ?? approvalId,
      resourceLabel: agentName,
      summary: `${summary}${from ? ` · from ${from}` : ''}${authority.confirmedWith ? ` · confirmed with ${authority.confirmedWith}` : ''}${card?.requestCode ? ` · Request ${card.requestCode}` : ''}`,
      linkPath: null,
      metadata: metadata as unknown as Record<string, unknown>,
    });
  };

  /** Read both person bars again when the held action commits. */
  const personFromFacts = (facts: RequestFacts): Person | StepUpCommitResult => {
    const authority = decisionAuthority(facts, options.isLoginEnabled);
    if (!authority.allowed) {
      const body = decisionRefusalProblem(authority);
      return { status: body.status, body };
    }
    const refusal = requirePersonToDecide(facts, options.isLoginEnabled);
    if (refusal) return { status: refusal.status, body: refusal };
    return { ...authority, facts };
  };
  const personOrRefuse = (c: Context<ApiEnv>): Person | Response => {
    const result = personFromFacts(honoRequestFacts(c));
    return 'facts' in result ? result : sendProblem(c, result.body as Problem);
  };

  /** A stored device label, never a browser-supplied label on the answer. */
  const answeringFrom = async (facts: RequestFacts): Promise<string | undefined> =>
    (await remoteAnswerDevice(facts))?.label;

  /** Answer a decision failure with its problem document. */
  const failed = (c: Context<ApiEnv>, failure: ApprovalDecisionFailure): Response =>
    sendProblem(c, decisionFailureProblem(failure));
  /** A commit's refusal: the problem, with its own status. */
  const refused = (body: Problem): StepUpCommitResult => ({ status: body.status, body });

  /**
   * Put back what an Always allow wrote, after the yes it came with was refused.
   * Each key goes back to its value from before the write; a key the write did
   * not change is left alone.
   *
   * @returns Whether the setting is back as it was, or was left alone because
   *   something else changed it since.
   */
  const undoAlwaysAllow = async (
    permissions: NonNullable<ApprovalsRouterOptions['permissions']>,
    write: { agentId: string; changes: PermissionChange[] },
    approvalId: string,
    writer: PermissionWriter
  ): Promise<boolean> => {
    const actions: Record<string, PermissionState | null> = {};
    const expectActions: Record<string, PermissionState | null> = {};
    for (const change of write.changes) {
      if (change.key.kind !== 'action') continue;
      actions[change.key.action] = change.before as PermissionState | null;
      expectActions[change.key.action] = change.after as PermissionState | null;
    }
    if (Object.keys(actions).length === 0) return true;
    try {
      // Compare-and-set: a key goes back only while it still holds what THIS
      // write put there, so a later change by anyone else is never undone.
      await permissions.setAgent(
        write.agentId,
        { actions, expectActions, surface: 'undo', approvalId },
        writer
      );
      return true;
    } catch (err) {
      logger.error('[Approvals] Always allow was saved but its yes was refused, and undo failed', {
        approvalId,
        err: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  /** The tail of each Always allow for one agent and action; see the grant route. */
  const alwaysQueue = new Map<string, Promise<unknown>>();

  /**
   * Run `work` after every earlier Always allow for the same agent and action
   * has finished, in arrival order.
   *
   * @param key - The agent and the action.
   * @param work - The answer to run.
   */
  const serializedAlways = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const previous = alwaysQueue.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.catch(() => undefined);
    alwaysQueue.set(key, tail);
    void tail.then(() => {
      if (alwaysQueue.get(key) === tail) alwaysQueue.delete(key);
    });
    return run;
  };

  /**
   * Answer yes to one card, once or always, reading the card afresh (a queued
   * Always allow may find it already answered).
   *
   * @param approvalId - The card being answered.
   * @param authority - The person bars' verdict.
   * @param answer - Once or always.
   */
  const grantAnswer = async (
    approvalId: string,
    authority: Person,
    answer: ApprovalAnswer,
    expectedHash?: string
  ): Promise<StepUpCommitResult> => {
    const result = (body: unknown, status = 200): StepUpCommitResult => ({ status, body });
    if (expectedHash && approvals.stepUpHash(approvalId) !== expectedHash)
      return decisionFailureResponse('different-request');
    const scope = approvals.answerScope(approvalId);
    if (!scope) return decisionFailureResponse('unknown');
    if (approvals.getPending(approvalId)?.cannotAllow) return decisionFailureResponse('incomplete');

    /** What an Always allow wrote, so a refused yes can put it back. */
    let alwaysWrite: { agentId: string; changes: PermissionChange[] } | undefined;
    if (answer === 'always') {
      // Every Always-allow refusal comes BEFORE anything is granted: a caller
      // that asked for two things and can only have one gets neither, and is
      // told which part failed.
      const agent = scope.agentPath ? options.permissions?.agentByPath(scope.agentPath) : undefined;
      if (!scope.alwaysOffered || !scope.area || !agent || !options.permissions) {
        return refused(problemBody('always_not_offered', { detail: ALWAYS_NOT_OFFERED_MESSAGE }));
      }
      // A closed or already-answered card must not leave a setting behind.
      if (scope.state !== 'pending' || scope.closed) {
        return decisionFailureResponse(scope.closed ? 'expired' : 'not_pending');
      }
      // The setting first, then the yes: granting is what wakes a held call, so
      // the resumed call and the new setting agree (see the module TSDoc).
      try {
        const changes = await options.permissions.setAgent(
          agent.id,
          {
            actions: { [scope.capabilityId]: 'allowed' },
            surface: 'request-card',
            approvalId,
          },
          writerForPosture(authority.posture, authority.facts.user)
        );
        alwaysWrite = { agentId: agent.id, changes };
      } catch (err) {
        if (err instanceof PermissionError) return refused(permissionProblemBody(err));
        logger.error('[Approvals] Always allow could not be recorded; nothing was granted', {
          approvalId,
          err: err instanceof Error ? err.message : String(err),
        });
        return refused(
          problemBody('internal_error', {
            detail: 'DorkOS couldn’t save Always allow, so it allowed nothing. Try again.',
          })
        );
      }
    }

    // An agent's front-door raise runs its stored write once on this yes (DOR-4355 M4).
    if (isAgentRaiseCard(scope.capabilityId)) {
      const answered = await grantAgentRaise(
        approvalId,
        writerForPosture(authority.posture, authority.facts.user).actorLabel,
        () =>
          expectedHash && approvals.stepUpHash(approvalId) !== expectedHash
            ? 'different-request'
            : approvals.grant(
                approvalId,
                authority.posture === 'signed-in-operator' ? authority.decidedBy : undefined
              )
      );
      if ('failure' in answered) return decisionFailureResponse(answered.failure);
      if (answered.status < 400) auditAnswer(approvalId, scope, answer, authority);
      return result(answered.body, answered.status);
    }

    // Who said yes, kept with the yes: a change only the owner of this DorkOS
    // may make is checked against it when the yes is spent (DOR-2678).
    const failure =
      expectedHash && approvals.stepUpHash(approvalId) !== expectedHash
        ? 'different-request'
        : approvals.grant(
            approvalId,
            authority.posture === 'signed-in-operator' ? authority.decidedBy : undefined
          );
    if (failure) {
      // Another answer won the card while the setting was being saved: the yes
      // did not happen, so neither may the setting it came with.
      if (alwaysWrite && options.permissions) {
        const undone = await undoAlwaysAllow(
          options.permissions,
          alwaysWrite,
          approvalId,
          writerForPosture(authority.posture, authority.facts.user)
        );
        if (!undone) {
          return refused(
            problemBody('internal_error', {
              detail: 'Someone answered first, and Always allow stayed saved. Check Permissions.',
            })
          );
        }
      }
      return decisionFailureResponse(failure);
    }
    auditAnswer(approvalId, scope, answer, authority);
    return result({ ok: true, approvalId, outcome: 'granted', answer });
  };

  // GET /pending -- approvals still waiting on a person, a page at a time,
  // oldest first on when each was asked (DOR-4982). Every reader sees the same
  // cards, so the cursor is plain; only the answer hints below differ.
  router.get('/pending', async (c) => {
    const facts = honoRequestFacts(c);
    const from = await answeringFrom(facts);
    return answerPage(c, {
      list: 'approvals-pending',
      noun: 'approvals',
      // Resolve the asking folders' projects first (spec `flow-multiproject`
      // §6.2), so every card this read builds carries its project.
      read: async () => {
        await projectsOfFolders(approvals.pendingFolders());
        // Names in a card's reason, only for a reader the live event sends them to.
        return approvals.listPending(operatorAudience(readCallerPrincipal(facts)));
      },
      keyOf: (card) => oldestFirstKey([card.requestedAt, card.approvalId]),
      show: (card) => {
        // A front-door settings card is confirmed at this computer too, so its
        // card says so there rather than springing the sheet (Security M1 on #3878).
        const deskConfirms =
          isAtThisComputer(facts) &&
          card.capabilityId === CONFIG_PATCH_CAPABILITY &&
          configPatchCardTouchesFrontDoor(card.approvalId) &&
          !deskGoesOnWithoutSheet(facts);
        const hint = from ?? (deskConfirms ? 'this computer' : undefined);
        const stepUp = !isAtThisComputer(facts) || deskConfirms;
        return { ...card, answerNeedsStepUp: stepUp, ...(hint ? { answeringFrom: hint } : {}) };
      },
    });
  });

  // GET /:id/full-detail -- the full list behind a Marketplace summary card.
  // Open like `/pending`: it is the same card's text, swept the same way.
  router.get('/:id/full-detail', (c) => {
    const text = approvals.fullDetail(c.req.param('id'));
    if (text === undefined) {
      return problem(c, 'not_found', { detail: 'No waiting card has a full list.' });
    }
    return c.json({ text });
  });

  /** A yes, once or from now on, for a caller the person bars already let through. */
  const grant = async (c: DecisionContext, authority: Person, answer: ApprovalAnswer) => {
    const spend = approvals.answerScope(c.req.param('id'))?.spend === true;
    const id = c.req.param('id');
    // A paid run's bars, at the tap and again at a held answer's confirmation.
    const refuseSpend = (facts: RequestFacts) =>
      spend
        ? refusePaidRunAnswer(facts, {
            approvalId: id,
            answer,
            isLoginEnabled: options.isLoginEnabled,
            tapRefusal: options.spending?.tapRefusal,
            deny: (approvalId, receipt) => approvals.deny(approvalId, receipt),
          })
        : null;
    const spendRefused = refuseSpend(authority.facts);
    if (spendRefused) return sendProblem(c, spendRefused);

    // Two Always allows for the same agent and action run one after the other:
    // run side by side, both would read "not set" before either wrote, and the
    // loser's undo would take back the winner's setting (see the module TSDoc).
    const first = approvals.answerScope(id);
    const key =
      answer === 'always' && first?.agentPath
        ? `${first.agentPath}\0${first.capabilityId}`
        : undefined;
    const apply = (person: Person, expectedHash?: string) => {
      const run = () => grantAnswer(id, person, answer, expectedHash);
      return key ? serializedAlways(key, run) : run();
    };
    // At this computer two answers are confirmed too: Always allow, which saves a
    // standing rule like the tool prompt's, and a settings card that changes a
    // front-door setting, the bar the settings page's own write meets (Security
    // M1 on #3878). With no owner yet there is no password, so the desk goes on.
    const holdsAtDesk =
      !deskGoesOnWithoutSheet(authority.facts) &&
      (answer === 'always' ||
        // A permission change lasts whichever answer allows it (Security S1).
        first?.capabilityId === CHANGE_PERMISSION_ID ||
        // An agent's front-door raise meets the bar the person's own write meets.
        isAgentRaiseCard(first?.capabilityId) ||
        (first?.capabilityId === CONFIG_PATCH_CAPABILITY && configPatchCardTouchesFrontDoor(id)));
    // Gated on what the answer grants: a one-time answer to a runtime tool ask grants
    // nothing lasting, so it needs no confirmation from away, as in the chat (W16).
    if (
      !grantsPower({ kind: cardDecisionEffect(first?.capabilityId, answer) }) ||
      (isAtThisComputer(authority.facts) && !holdsAtDesk)
    ) {
      const result = await apply(authority);
      if (result.status >= 400 && isProblem(result.body)) return sendProblem(c, result.body);
      return c.json(result.body as never, result.status as ContentfulStatusCode);
    }
    const card = approvals.getPending(id);
    if (!first || !card) return failed(c, 'unknown');
    if (card.cannotAllow) return failed(c, 'incomplete');
    if (first.state !== 'pending' || first.closed)
      return failed(c, first.closed ? 'expired' : 'not_pending');
    if (
      answer === 'always' &&
      (!first.alwaysOffered ||
        !first.area ||
        !first.agentPath ||
        !options.permissions?.agentByPath(first.agentPath))
    ) {
      return problem(c, 'always_not_offered', { detail: ALWAYS_NOT_OFFERED_MESSAGE });
    }
    const hash = approvals.stepUpHash(id)!;
    if (authority.facts.user?.credential !== 'cookie' || !authority.facts.user.sessionId) {
      return problem(c, 'person_only', { detail: 'Sign in to DorkOS to decide an approval.' });
    }
    const from = await answeringFrom(authority.facts);
    return holdForStepUp(c, {
      kind: answer === 'always' ? 'approval.grant-always' : 'approval.grant',
      target: id,
      input: { approvalId: id, answer, hash },
      binding: { hash, currentHash: () => approvals.stepUpHash(id) },
      reason: card.summary,
      // The sheet says to check the code itself, under the code (designer, DOR-4355).
      notes: card.requestedBy ? [`Asked by ${approvalRequesterLabel(card.requestedBy)}.`] : [],
      commit: async (confirming) => {
        const person = personFromFacts(confirming);
        if (!('facts' in person)) return person;
        // The same network rule as the request: a confirmation finished on the network allows nothing.
        const network = refuseApprovalYesFromNetwork(confirming);
        if (network) return refused(problemBody('not_from_network', { detail: network.error }));
        const spendAtConfirm = refuseSpend(confirming);
        if (spendAtConfirm) return refused(spendAtConfirm);
        return apply({ ...person, answeringFrom: from, confirmedWith: 'password' }, hash);
      },
    });
  };

  // POST /:id/dismiss-suggestion -- "Not now" on the Always allow suggestion
  //
  // Guarded like an answer: only the person the suggestion is for may turn it
  // off, and an agent that could would be quieting a question about itself.
  // Recorded as a `permission.suggestion_dismissed` event, which is what the
  // suggestion reads, so it stays off for this agent and action for good.
  router.post('/:id/dismiss-suggestion', async (c) => {
    const authority = personOrRefuse(c);
    if (authority instanceof Response) return authority;
    const id = c.req.param('id');
    const scope = approvals.answerScope(id);
    if (!scope) return failed(c, 'unknown');
    if (!scope.agentPath || !scope.alwaysOffered) {
      return problem(c, 'always_not_offered', {
        detail: 'This request never suggests Always allow, so there’s nothing to turn off.',
      });
    }
    if (options.activity) {
      const writer = writerForPosture(authority.posture, authority.facts.user);
      const agent = options.permissions?.agentByPath(scope.agentPath);
      const agentName = agent ? agent.displayName || agent.name : 'this agent';
      const metadata: PermissionSuggestionDismissedMetadata = {
        ...(agent ? { agentId: agent.id } : {}),
        agentPath: scope.agentPath,
        action: scope.capabilityId,
        approvalId: id,
      };
      await options.activity.emit({
        actorType: writer.actorType,
        actorLabel: writer.actorLabel,
        ...(writer.actorId ? { actorId: writer.actorId } : {}),
        category: 'permissions',
        eventType: PERMISSION_SUGGESTION_DISMISSED_EVENT,
        resourceType: agent ? 'agent' : 'approval',
        resourceId: agent?.id ?? id,
        resourceLabel: agentName,
        summary: `Stopped suggesting Always allow for ${agentName} running "${titleFor(scope.capabilityId)}"`,
        linkPath: null,
        metadata: metadata as unknown as Record<string, unknown>,
      });
    }
    return c.json({ ok: true, approvalId: id });
  });

  /**
   * A no, for a caller the person bars already let through. Deny never needs a
   * per-action confirmation: an agent that can deny can bury the card a person
   * would have answered, so it meets the same person bars as a yes.
   */
  const deny = async (c: DecisionContext, authority: Person, reason: string | undefined) => {
    // From the network a Deny carries no reason: the agent reads it, in a turn that
    // may run at its own level (DOR-3037). A bare Deny still lands, and so does
    // the owner's own reason (DOR-3242).
    if (reason?.trim() && networkTurnHeld(honoRequestFacts(c))) {
      return problem(c, 'not_from_network', { detail: NETWORK_DENY_REASON_REFUSAL });
    }
    const id = c.req.param('id');
    const scope = approvals.answerScope(id);
    const failure = approvals.deny(id, reason);
    if (failure) return failed(c, failure);
    discardAgentRaise(id);
    if (scope)
      auditAnswer(id, scope, 'deny', {
        ...authority,
        answeringFrom: await answeringFrom(authority.facts),
      });
    return c.json({
      ok: true,
      approvalId: id,
      outcome: approvals.declineKind(id) === 'incomplete' ? 'incomplete' : 'denied',
    });
  };

  // POST /:id/decision -- a person's answer: once, always, or deny with a reason.
  // The order is the old grant's and deny's: the person bars, then (for anything
  // but a deny) the network refusal, and only then the body's own checks.
  router.post('/:id/decision', async (c) => {
    const authority = personOrRefuse(c);
    if (authority instanceof Response) return authority;
    const raw = readJsonBody(c, { emptyAs: {} });
    if ((raw as { answer?: unknown } | null)?.answer !== 'deny') {
      // The network may only deny (DOR-3648). That covers every narrower network bar:
      // destructive (DOR-2969), raising what agents may do (DOR-3037) and a
      // paid run (DOR-4204 PR 2, Security Must 2).
      const network = refuseApprovalYesFromNetwork(honoRequestFacts(c));
      if (network) return problem(c, 'not_from_network', { detail: network.error });
    }
    const parsed = ApprovalDecisionBodySchema.safeParse(raw);
    if (!parsed.success) return validationProblem(c, parsed.error);
    const body = parsed.data;
    return body.answer === 'deny'
      ? deny(c, authority, body.reason)
      : grant(c, authority, body.answer);
  });

  registerHookReviewRoutes(router, approvals, personOrRefuse, options.dorkHome);
  return router;
}
