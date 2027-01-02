/**
 * What a person's answer to an approval does: the work behind `approvals.answer_approval`,
 * `approvals.dismiss_suggestion` and `approvals.ask_again` (DOR-5542). Who may answer, and in what
 * order an answer is read, are the capabilities'
 * (`services/core/approvals/doors/approval-answer-capabilities.ts`).
 *
 * ## Three answers, and each one is audited (spec `agent-permissions` D7, D14)
 *
 * `once` allows this call. `always` also sets this action to Allowed for the agent that asked,
 * through the same permission service Settings writes through, BEFORE the approval is granted:
 * granting is what wakes the held call, so the resumed call and the new setting agree. `always` is
 * refused (409 `always_not_offered`) on the same three rules the card's `alwaysOffered` is computed
 * from, and before anything is granted. Hiding the button is not the check; this is.
 *
 * Every answer, a no included, writes exactly one `permission.answered` Activity event, labelled by
 * the honesty rule: with login off it is "Someone on this computer", never "You". An Always allow
 * also writes the `permission.changed` event for the setting it created.
 *
 * The setting is written, then the approval is granted, as two steps. Only a second answer to the
 * same card landing in the gap between the two can refuse this call's yes after the setting is
 * saved. When that happens the setting goes back as it was, through the same service with
 * `surface: 'undo'` and the approval's id. The reversal is a compare-and-set, so it never undoes a
 * change somebody made in the gap. Only a failure of the reversal itself can leave the setting
 * behind; it is logged, and the person is told to check the agent's Permissions page.
 *
 * @module routes/approval-answers
 */
import {
  approvalRequesterLabel,
  type ApprovalAnswer,
  type ApprovalDecisionResponse,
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
import { isProblem, type Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';

import { logger } from '../lib/logger.js';
import {
  discardAgentRaise,
  grantAgentRaise,
  isAgentRaiseCard,
} from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import { INCOMPLETE_APPROVAL_MESSAGE } from '../services/core/approvals/approval-completeness.js';
import type {
  AnsweringPerson,
  AnswerPlace,
  AnswerRefused,
  ApprovalAnswerWork,
} from '../services/core/approvals/doors/approval-answer-capabilities.js';
import type {
  ApprovalAnswerScope,
  ApprovalDecisionFailure,
  ApprovalService,
} from '../services/core/approvals/index.js';
import {
  APPROVAL_YES_NOT_FROM_NETWORK,
  grantsPower,
} from '../services/core/approvals/model/approval-answer-policy.js';
import {
  CONFIG_PATCH_CAPABILITY,
  configPatchCardTouchesFrontDoor,
} from '../services/core/approvals/model/front-door-cards.js';
import { cardDecisionEffect } from '../services/core/approvals/model/runtime-tool-asks.js';
import { sealHeldState } from '../services/core/capabilities/capability-definition.js';
import {
  PermissionError,
  type PermissionAgentRef,
  type PermissionService,
  type PermissionWriter,
} from '../services/core/permissions/index.js';
import { CHANGE_PERMISSION_ID } from '../services/core/permissions/permission-capabilities.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { askAgainAboutHook } from './approval-ask-again.js';
import { permissionProblemBody, writerForDecisionPass } from './permissions.js';
import { NETWORK_DENY_REASON_REFUSAL } from './session-answer-network.js';

/** Optional collaborators the boot wiring supplies; omitted in unit tests. */
export interface ApprovalAnswerOptions {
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
   * Resolves a capability's human-facing title for the answer's audit line.
   * Omitted in boots without a registry, where an unknown id is named by itself.
   */
  describeCapability?: (capabilityId: string) => { title: string } | undefined;
  /**
   * The monthly spend limit's check at the tap (DOR-4204 PR 2, spec §4.4):
   * the receipt to answer with when a paid-run card no longer fits the limit,
   * or `null` when it does. Omitted where no limit is wired.
   */
  spending?: { tapRefusal: (approvalId: string) => string | null };
}

const refused = (problem: Problem): AnswerRefused => ({ refused: problem });

/** The refusal of Always allow on a card that does not offer it. */
const alwaysNotOffered = () =>
  problemBody('always_not_offered', {
    detail: "Always allow isn't offered for this request. Answer it with Allow or Deny.",
  });

/**
 * The problem for a decision that could not be recorded. Each failure has its own way out: a card
 * nobody knows, one already answered, one whose window closed, one that can only be declined, and
 * one that changed while the person confirmed it.
 */
function failureProblem(failure: ApprovalDecisionFailure | 'different-request'): Problem {
  switch (failure) {
    case 'incomplete':
      return problemBody('conflict', { detail: INCOMPLETE_APPROVAL_MESSAGE });
    case 'unknown':
      return problemBody('not_found', { detail: 'No such approval.' });
    case 'not_pending':
      return problemBody('already_resolved', { detail: 'This approval was already decided.' });
    case 'expired':
      return problemBody('expired', { detail: 'This approval expired before it was decided.' });
    case 'different-request':
      return problemBody('precondition_failed', {
        detail: 'That confirmation was for a different request. Confirm this one.',
      });
  }
}

/** The writer the bar's pass names. Every answer arrives with one. */
function writerOf(person: AnsweringPerson): PermissionWriter {
  const writer = writerForDecisionPass(person.pass);
  if (!writer) throw new Error('An approval was answered with no person.');
  return writer;
}

/**
 * Build the work behind a person's answers. One instance serves both of each answer's doors, so
 * its queue covers them together.
 *
 * @param approvals - The approval service that owns the token lifecycle.
 * @param options - Boot collaborators; see {@link ApprovalAnswerOptions}.
 */
export function approvalAnswerWork(
  approvals: ApprovalService,
  options: ApprovalAnswerOptions = {}
): ApprovalAnswerWork {
  /** The action, the way its card names it. */
  const titleFor = (capabilityId: string): string =>
    options.describeCapability?.(capabilityId)?.title ?? capabilityId;

  const agentOf = (scope: ApprovalAnswerScope): PermissionAgentRef | undefined =>
    scope.agentPath ? options.permissions?.agentByPath(scope.agentPath) : undefined;

  /**
   * Record one answer as exactly one `permission.answered` event (spec `agent-permissions` D14).
   * `emit` is fire-and-forget and never throws, so this cannot turn a recorded decision into a
   * failed request.
   */
  const auditAnswer = (
    approvalId: string,
    scope: ApprovalAnswerScope,
    answer: PermissionAnswer,
    person: AnsweringPerson,
    device: string | undefined
  ): void => {
    if (!options.activity) return;
    const writer = writerOf(person);
    const agent = agentOf(scope);
    const card = approvals.getPending(approvalId);
    const who = writer.attribution === 'signed-in' ? 'You' : writer.actorLabel;
    const agentName = agent
      ? agent.displayName || agent.name
      : (card?.requestedBy ?? 'an unidentified caller');
    const from = device ?? (person.atThisComputer ? undefined : 'another device');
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
      posture: person.pass.posture,
      ...(card?.requestCode ? { requestCode: card.requestCode } : {}),
      ...(from ? { answeringFrom: from } : {}),
      ...(person.confirmed ? { confirmedWith: 'password' as const } : {}),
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
      summary: `${summary}${from ? ` · from ${from}` : ''}${person.confirmed ? ' · confirmed with password' : ''}${card?.requestCode ? ` · Request ${card.requestCode}` : ''}`,
      linkPath: null,
      metadata: metadata as unknown as Record<string, unknown>,
    });
  };

  /**
   * Put back what an Always allow wrote, after the yes it came with was refused.
   * Each key goes back to its value from before the write; a key the write did
   * not change is left alone.
   *
   * @returns Whether the setting is back as it was, or was left alone because
   *   something else changed it since.
   */
  const undoAlwaysAllow = async (
    permissions: NonNullable<ApprovalAnswerOptions['permissions']>,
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

  /** The tail of each Always allow for one agent and action; see `grant` below. */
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

  /** The card a confirmed yes was bound to is the one still waiting. Always true with no confirm. */
  const sameCard = (approvalId: string, heldState: string | undefined): boolean =>
    heldState === undefined || sealHeldState(approvals.stepUpHash(approvalId) ?? '') === heldState;

  /**
   * Answer yes to one card, once or always, reading the card afresh (a queued Always allow may
   * find it already answered).
   */
  const grantAnswer = async (
    approvalId: string,
    answer: ApprovalAnswer,
    person: AnsweringPerson,
    heldState: string | undefined,
    device: string | undefined
  ): Promise<ApprovalDecisionResponse | AnswerRefused> => {
    if (!sameCard(approvalId, heldState)) return refused(failureProblem('different-request'));
    const scope = approvals.answerScope(approvalId);
    if (!scope) return refused(failureProblem('unknown'));
    if (approvals.getPending(approvalId)?.cannotAllow) return refused(failureProblem('incomplete'));
    const writer = writerOf(person);

    /** What an Always allow wrote, so a refused yes can put it back. */
    let alwaysWrite: { agentId: string; changes: PermissionChange[] } | undefined;
    if (answer === 'always') {
      // Every Always-allow refusal comes BEFORE anything is granted: a caller
      // that asked for two things and can only have one gets neither, and is
      // told which part failed.
      const agent = agentOf(scope);
      if (!scope.alwaysOffered || !scope.area || !agent || !options.permissions) {
        return refused(alwaysNotOffered());
      }
      // A closed or already-answered card must not leave a setting behind.
      if (scope.state !== 'pending' || scope.closed) {
        return refused(failureProblem(scope.closed ? 'expired' : 'not_pending'));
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
          writer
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

    // Who said yes, kept with the yes: a change only the owner of this DorkOS
    // may make is checked against it when the yes is spent (DOR-2678).
    const recordYes = () =>
      sameCard(approvalId, heldState)
        ? approvals.grant(
            approvalId,
            person.pass.posture === 'signed-in-operator' ? person.pass.userId : undefined
          )
        : 'different-request';

    // An agent's front-door raise runs its stored write once on this yes (DOR-4355 M4).
    if (isAgentRaiseCard(scope.capabilityId)) {
      const raised = await grantAgentRaise(approvalId, writer.actorLabel, recordYes);
      if ('failure' in raised) return refused(failureProblem(raised.failure));
      if (raised.status >= 400) return refused(raiseProblem(raised.body));
      auditAnswer(approvalId, scope, answer, person, device);
      return raised.body as ApprovalDecisionResponse;
    }

    const failure = recordYes();
    if (failure) {
      // Another answer won the card while the setting was being saved: the yes
      // did not happen, so neither may the setting it came with.
      if (
        alwaysWrite &&
        options.permissions &&
        !(await undoAlwaysAllow(options.permissions, alwaysWrite, approvalId, writer))
      ) {
        return refused(
          problemBody('internal_error', {
            detail: 'Someone answered first, and Always allow stayed saved. Check Permissions.',
          })
        );
      }
      return refused(failureProblem(failure));
    }
    auditAnswer(approvalId, scope, answer, person, device);
    return { ok: true, approvalId, outcome: 'granted', answer };
  };

  /** Whether a yes at this computer is confirmed too. */
  const holdsAtDesk = (id: string, answer: ApprovalAnswer, place: AnswerPlace): boolean => {
    // With no owner yet there is no password, so the desk goes on.
    if (place.goesOnWithoutSheet) return false;
    // Always allow saves a standing rule like the tool prompt's (Security M1 on #3878).
    if (answer === 'always') return true;
    const action = approvals.answerScope(id)?.capabilityId;
    return (
      // A permission change lasts whichever answer allows it (Security S1).
      action === CHANGE_PERMISSION_ID ||
      // An agent's front-door raise meets the bar the person's own write meets.
      isAgentRaiseCard(action) ||
      // So does a settings card that changes a front-door setting.
      (action === CONFIG_PATCH_CAPABILITY && configPatchCardTouchesFrontDoor(id))
    );
  };

  return {
    refuseYesFrom: (place) =>
      // The network may only deny (DOR-3648). That covers every narrower network bar: destructive
      // (DOR-2969), raising what agents may do (DOR-3037) and a paid run (Security Must 2).
      place.fromNetwork
        ? problemBody('not_from_network', { detail: APPROVAL_YES_NOT_FROM_NETWORK })
        : undefined,

    refusePaidRun: (id, answer, place) => {
      if (approvals.answerScope(id)?.spend !== true) return undefined;
      // Money leaves the owner's account: under login, only the owner answers (Security Must 2).
      if (!place.mayAllowPaidRun) {
        return problemBody('owner_only', {
          detail: 'Only the owner of this DorkOS can allow a paid run.',
        });
      }
      // "Always" for money is the monthly limit, set in Connections.
      if (answer === 'always') {
        return problemBody('always_not_offered', {
          detail: 'Paid runs are allowed once at a time.',
        });
      }
      // A limit set or used up since the card was raised, or while the sheet was open.
      const receipt = options.spending?.tapRefusal(id) ?? null;
      if (receipt === null) return undefined;
      approvals.deny(id, receipt);
      // The spending service's own fixed receipt, the sentence the card shows.
      return problemBody('spend_limit_reached', { detail: receipt });
    },

    // Gated on what the answer grants: a one-time answer to a runtime tool ask grants
    // nothing lasting, so it needs no confirmation from away, as in the chat (W16).
    holds: (id, answer, place) =>
      grantsPower({ kind: cardDecisionEffect(approvals.answerScope(id)?.capabilityId, answer) }) &&
      (!place.atThisComputer || holdsAtDesk(id, answer, place)),

    statement: (id, answer, place) => {
      const scope = approvals.answerScope(id);
      const card = approvals.getPending(id);
      const hash = approvals.stepUpHash(id);
      if (!scope || !card || hash === undefined) return refused(failureProblem('unknown'));
      if (card.cannotAllow) return refused(failureProblem('incomplete'));
      if (scope.state !== 'pending' || scope.closed) {
        return refused(failureProblem(scope.closed ? 'expired' : 'not_pending'));
      }
      if (answer === 'always' && (!scope.alwaysOffered || !scope.area || !agentOf(scope))) {
        return refused(alwaysNotOffered());
      }
      if (!place.signedInSession) {
        return refused(
          problemBody('person_only', { detail: 'Sign in to DorkOS to decide an approval.' })
        );
      }
      return {
        action: answer === 'always' ? 'approval.grant-always' : 'approval.grant',
        target: id,
        input: { approvalId: id, answer, hash },
        reason: card.summary,
        // The sheet says to check the code itself, under the code (designer, DOR-4355).
        notes: card.requestedBy ? [`Asked by ${approvalRequesterLabel(card.requestedBy)}.`] : [],
        boundTo: {
          worked: hash,
          current: () => approvals.stepUpHash(id) ?? null,
          shownHash: hash,
        },
        heldState: hash,
      };
    },

    grant: async (id, answer, person, heldState) => {
      // Two Always allows for the same agent and action run one after the other: run side by side,
      // both would read "not set" before either wrote, and the loser's undo would take back the
      // winner's setting.
      const scope = approvals.answerScope(id);
      const device = person.confirmed ? await person.answeringFrom() : undefined;
      const run = () => grantAnswer(id, answer, person, heldState, device);
      return answer === 'always' && scope?.agentPath
        ? serializedAlways(`${scope.agentPath}\0${scope.capabilityId}`, run)
        : run();
    },

    // A no never needs a per-action confirmation.
    deny: async (id, reason, person) => {
      // From the network a no carries no reason: the agent reads it, in a turn that may run at its
      // own level (DOR-3037). A bare no still lands, and so does the owner's own reason (DOR-3242).
      if (reason?.trim() && person.turnHeld) {
        return refused(problemBody('not_from_network', { detail: NETWORK_DENY_REASON_REFUSAL }));
      }
      const scope = approvals.answerScope(id);
      const failure = approvals.deny(id, reason);
      if (failure) return refused(failureProblem(failure));
      discardAgentRaise(id);
      if (scope) auditAnswer(id, scope, 'deny', person, await person.answeringFrom());
      return {
        ok: true,
        approvalId: id,
        outcome: approvals.declineKind(id) === 'incomplete' ? 'incomplete' : 'denied',
      };
    },

    // Guarded like an answer: an agent that could turn this off would be quieting a question about
    // itself. The event is what the suggestion reads, so it stays off for good.
    dismissSuggestion: async (id, person) => {
      const scope = approvals.answerScope(id);
      if (!scope) return refused(failureProblem('unknown'));
      if (!scope.agentPath || !scope.alwaysOffered) {
        return refused(
          problemBody('always_not_offered', {
            detail: 'This request never suggests Always allow, so there’s nothing to turn off.',
          })
        );
      }
      if (options.activity) {
        const writer = writerOf(person);
        const agent = agentOf(scope);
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
      return { ok: true, approvalId: id };
    },

    askAgain: (id) => {
      const outcome = askAgainAboutHook(approvals, id, options.dorkHome);
      return typeof outcome === 'string' ? { ok: true, approvalId: outcome } : refused(outcome);
    },
  };
}

/** An agent raise's own refusal: the problem its write answered with. */
function raiseProblem(body: unknown): Problem {
  return isProblem(body)
    ? body
    : problemBody('internal_error', { detail: 'That didn’t work. Try again.' });
}
