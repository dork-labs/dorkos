/**
 * What an approval card says about a call: the sentence naming who asked and what they want to
 * run, the label for who asked, and the one value shown verbatim beside it.
 * Split out of `tier-enforcement.ts`, which re-exports it and is the gate that
 * calls it.
 *
 * @module services/core/capabilities/approval-card/gated-attempt-sentence
 */
import {
  serviceActionArgumentText,
  type ApprovalServiceAction,
  type ApprovalSubject,
} from '@dorkos/shared/approval-schemas';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import {
  extensionSourcePhrase,
  joinSummaryFields,
  readApprovalInputPath,
  redactSecretsInText,
  renderRequesterLabel,
  subjectDisplayFields,
  summaryFieldsNamingSubject,
} from '../../approvals/index.js';
// Type-only: the gate imports this module, never the reverse at runtime.
import type { GatedAction } from '../tier-enforcement.js';
import type { CardDetail } from './tier-decision.js';
import type { BoundCaller } from '../context/bound-caller.js';

/** Who a card says asked: an agent, or a program or peer by its name. */
export type Asker = Pick<AgentIdentity, 'displayName' | 'agentPath'>;

/**
 * Who a card says asked, and the label its approval records; neither for a
 * caller nothing names.
 *
 * @param identity - The calling agent, when it identified itself.
 * @param boundCaller - The caller its approval is bound to, for one that is not an agent.
 */
export function askerOf(
  identity: AgentIdentity | undefined,
  boundCaller: BoundCaller | undefined
): { who?: Asker; requestedBy?: string } {
  const name = identity ? undefined : boundCaller?.name();
  const who = identity ?? (name ? { displayName: name, agentPath: '' } : undefined);
  if (!who) return {};
  return { who, requestedBy: renderRequesterLabel(who.displayName || who.agentPath) };
}

/**
 * The plain sentence a person reads on the approval card.
 *
 * Says who asked, what they want to run (the registry's title, never the
 * requester's own words), and the arguments that decide what it does.
 *
 * ## The requester cannot forge this sentence
 *
 * Everything caller-controlled — argument values AND the agent's own display name
 * — is rendered through `services/core/approvals/approval-summary.ts`, which
 * quotes strings, caps each value, and strips anything token-shaped. Review
 * reproduced the attack this closes: `{ name: 'pkg, purge: no', purge: true }` used
 * to render a fake `purge: no` before the real `purge: yes`, and padding the
 * injected value pushed the true one out of the card's clamp. Read that module
 * before changing the rendering.
 *
 * Which fields appear is the action's own declaration (`approvalDisplayFields`),
 * so a field like `confirmationToken` never reaches a card, an event, or the
 * agent-readable pending list.
 *
 * An unidentified caller is named as such rather than dressed up as an agent: a
 * person deciding an irreversible action should be able to see that DorkOS does
 * not know who asked.
 *
 * ## The subject field is rendered by NAME, and only here
 *
 * When the caller resolved a {@link ApprovalSubject}, the argument that names the
 * target renders as the registry's name for it instead of the raw id — so
 * `agentId: "01KXQ3P7ADJY9DSXMZW1XGWCV4"` becomes `agent: "Lab Scout"`. That
 * substitution happens in this one function, so every surface that renders THIS
 * SENTENCE gets the name without changing. That is a smaller set than it looks:
 * the approvals card and the stored approval row read it, while the Activity
 * feed composes its own line from `action.title` (`capability-gate-audit.ts`)
 * and the notification carries the title only, deliberately without argument
 * values (`notification-registry.ts`). So no surface loses the id by this
 * substitution — not because they all read the sentence, but because the ones
 * that do not never showed the id in the first place.
 *
 * The id does not disappear — it moves. The card carries it as
 * `PendingApproval.subject.id` beside the name, which is where a person checks
 * one against the other. Keeping BOTH in this sentence would spend the summary's
 * length budget re-printing the thing the subject block already shows, and the
 * budget is what stops a padded argument from crowding out a real one.
 *
 * With no subject resolved, nothing here changes: the raw id renders as it
 * always did. That is the whole fail-closed story — a card can lose the name,
 * never the argument.
 *
 * ## A connected-app action is described by what it does
 *
 * With a {@link ApprovalServiceAction}, the sentence names the action, the app
 * and the account instead of the two ids the action's input carries, and lists
 * the argument lines the card shows. Every value is quoted, and every label was
 * reduced to letters and digits where it was built, so a value still cannot
 * forge a second field.
 *
 * @param action - The capability or tool being requested.
 * @param input - The parsed input the approval is bound to.
 * @param identity - The agent asking, when it identified itself, or a named program's label.
 * @param subject - The named target, when the caller could resolve one.
 * @param serviceAction - The connected-app action in words, when this is one.
 * @param sessionId - The calling chat, for an action whose card names what that chat found.
 * @returns The card summary.
 */
export function describeGatedAttempt(
  action: GatedAction,
  input: unknown,
  identity?: Asker,
  subject?: ApprovalSubject,
  serviceAction?: ApprovalServiceAction,
  sessionId?: string
): string {
  const who = identity
    ? `${JSON.stringify(renderRequesterLabel(identity.displayName || identity.agentPath))} `
    : 'An unidentified caller ';
  if (serviceAction) {
    // Recipients first (DOR-4592): this sentence is what the audit and notifications read.
    const lines = serviceActionArgumentText(serviceAction);
    return redactSecretsInText(
      `${who}wants to run "${serviceAction.actionName}" in ${serviceAction.serviceName} on ` +
        `${JSON.stringify(serviceAction.accountLabel)}${lines ? ` with ${lines}` : ''}`
    );
  }
  // An action's own sentence is DorkOS's source, never an extension's: the
  // extension layer builds definitions without it.
  if (action.approvalSentence && !action.source) {
    return redactSecretsInText(`${who}${action.approvalSentence(input)}`);
  }
  const { fields, subjectField } = subjectDisplayFields(action, input, subject !== undefined);
  const clause = joinSummaryFields(
    summaryFieldsNamingSubject(
      action.approvalView ? action.approvalView(input, sessionId) : input,
      fields,
      subject,
      subjectField
    )
  );
  const detail = clause ? ` with ${clause}` : '';
  // A core title is declared in DorkOS's own source, so it is written as is. An
  // extension's title and name are its author's text (DOR-2685): both are
  // JSON-quoted, so neither can close the quote and forge a field after it,
  // and the card says which extension the tool comes from. `contribute` also
  // refuses quotes and control characters in both. The whole sentence gets
  // the secret sweep either way, because this string is broadcast.
  if (action.source) {
    return redactSecretsInText(
      `${who}wants to run ${JSON.stringify(action.title)}` +
        `${extensionSourcePhrase(action.source.name)}${detail}`
    );
  }
  return redactSecretsInText(`${who}wants to run "${action.title}"${detail}`);
}

/**
 * The verbatim value the card shows beside the summary, when the action declares
 * a detail field and the input actually carries a string there. Otherwise the
 * action's own `approvalViewDetail`, when it declares one and it says anything
 * (DOR-4775: the full list of settings a config patch changes).
 *
 * Only a string qualifies. An object or a number rendered into a card would be
 * `[object Object]` or a bare digit sitting under a heading promising the full
 * text, which is worse than showing nothing — and the conformance suite already
 * requires the declared field to be a real one, so a non-string here means the
 * caller simply did not send it (every detail field is optional today).
 *
 * Not swept or capped here: `ApprovalService.request` owns both, so every
 * producer of a detail passes through one place, exactly as summaries do.
 *
 * @param action - The action being gated.
 * @param input - The parsed input the approval binds to.
 * @returns The value to store, with its whole text when the action shortened it, or `undefined`.
 */
export function detailFor(action: GatedAction, input: unknown): CardDetail | undefined {
  const value = action.approvalDetailField
    ? readApprovalInputPath(input, action.approvalDetailField)
    : undefined;
  return typeof value === 'string' ? value : action.approvalViewDetail?.(input) || undefined;
}
