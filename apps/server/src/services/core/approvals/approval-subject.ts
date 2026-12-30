/**
 * Turning the opaque id on an approval card into the name of a real thing
 * (DOR-1929).
 *
 * ## The defect this closes
 *
 * A person was asked to approve four irreversible deletions that read, in full,
 * `mesh_unregister … with agentId: "01KXQ3P7ADJY9DSXMZW1XGWCV4"`. Every safety
 * property of the summary pipeline held — the value was quoted, capped, and
 * swept for secrets (`approval-summary.ts`) — and the card was still unanswerable,
 * because none of those properties makes a ULID mean anything. Hardening the
 * rendering was never the missing piece; naming the subject is.
 *
 * ## Why this is a seam and not a lookup at the render site
 *
 * {@link enforceCapabilityTier} is SYNCHRONOUS, and every registry that could
 * answer "what is this id called" is either async or service-bound. So the
 * resolution cannot happen inside the gate, and it must not happen in the
 * client, which never sees a tool's arguments at all — it renders a sentence the
 * server already composed.
 *
 * It happens one step earlier instead, in the async wrapper that already awaits
 * the caller's identity (`registry.invoke`), and the resolved subject is handed
 * to the gate as data. That is the same shape `resolveContext` already has, for
 * the same reason.
 *
 * ## Fail closed means fail to the id, never to a blank
 *
 * Every failure here — no declaration, no id at the declared path, a non-string
 * id, no resolver wired, a resolver that throws, a registry that no longer holds
 * the id — returns `undefined`, and an undefined subject leaves the card exactly
 * as it was before this module existed: the raw id, in the summary, unresolved.
 * A person is never shown a heading with nothing under it, and never shown a
 * card that quietly dropped the one argument that decides what runs.
 *
 * ## The label is not caller input
 *
 * A resolver is handed the caller's id and reads the name from the registry that
 * owns it. It never reads a name the caller supplied. The strongest thing a
 * malicious caller can do is point at a different REAL object — and the card
 * shows the id beside the name precisely so that shows up.
 *
 * That is not the same as the name being trustworthy: an agent's `displayName`
 * comes from its own `agent.json`, so an agent CAN name itself "DorkBot" and be
 * labelled that here. The id beside it is the answer, and it is why
 * `ApprovalSubject.id` is required rather than optional.
 *
 * One honest limit on that claim: the id goes through the same secret sweep
 * everything broadcast does, so an id that is a run of 32+ hex characters is
 * replaced by `(hidden)` and stops being checkable. No id in play is that shape
 * — ULIDs are 26 characters of Crockford base32 — and publishing a live token to
 * every connected client is the worse failure, so the sweep wins. A future id
 * format that IS hex would need this reconsidered, not just re-tested.
 *
 * @module services/core/approvals/approval-subject
 */
import {
  approvalSubjectPlace,
  revealHiddenApprovalText,
  type ApprovalSubject,
  type ApprovalSubjectKind,
} from '@dorkos/shared/approval-schemas';
import type { RequestField } from '@dorkos/shared/approval-request';
import { homeForShortFolders } from '../../../lib/boundary.js';

import {
  joinSummaryFields,
  readApprovalInputPath,
  redactSecretsInText,
  renderRequesterLabel,
  summaryFields,
} from './approval-summary.js';

/**
 * What an action declares about the argument that names its target.
 *
 * Declared beside `approvalDisplayFields` rather than derived from it: a display
 * field is "show this to the person", which is a different question from "this
 * one IS the thing", and only the second can be resolved to a name.
 */
export interface ApprovalSubjectDeclaration {
  /** Dotted path to the id argument, addressed exactly as a display field is. */
  field: string;
  /** Which registry holds the name for that id. */
  kind: ApprovalSubjectKind;
  /**
   * For an agent a call may name by its folder instead (`agentSelectorSchema`'s
   * `cwd`): the dotted path to that folder. The sentence names the agent in
   * place of whichever of the two the call sent. Only an action that names its
   * own subject (`describeApprovalSubject`) can resolve one from a folder: the
   * name must come from the agent file its write changes (DOR-5626).
   */
  folderField?: string;
}

/**
 * Reads one registry's own name for an id.
 *
 * Returns `undefined` for an id the registry does not hold, which is a normal
 * answer rather than an error — an agent can ask to delete something that is
 * already gone. A resolver may throw; the caller treats that the same way.
 */
export type ApprovalSubjectResolver = (
  id: string
) => string | undefined | Promise<string | undefined>;

/** The resolvers wired at boot, one per subject kind. */
export type ApprovalSubjectResolvers = Partial<
  Record<ApprovalSubjectKind, ApprovalSubjectResolver>
>;

let resolvers: ApprovalSubjectResolvers = {};

/**
 * Wire the registries that can name a subject.
 *
 * Called once at boot, where the services exist. Until it runs, and for any kind
 * it does not cover, {@link resolveApprovalSubject} resolves nothing — so an
 * unwired server shows the ids it always showed rather than failing a gated call.
 * Unwiring is a legibility regression, never a safety one, which is why this
 * fails soft where the tier gate itself fails hard.
 *
 * @param next - The resolvers to use, replacing any already wired.
 */
export function initApprovalSubjectResolvers(next: ApprovalSubjectResolvers): void {
  resolvers = next;
}

/**
 * Drop the wired resolvers. Test-only seam, mirroring `resetCapabilityTierGate`.
 */
export function resetApprovalSubjectResolvers(): void {
  resolvers = {};
}

/**
 * A subject as its card names it, with the whole of any name the card
 * shortens. `wholeNames` never leaves the server and is not a stored column: it
 * goes with the request text the person can read behind the card.
 */
export interface SubjectOnCard extends ApprovalSubject {
  wholeNames?: readonly RequestField[];
}

/** Add what the card shortened of a subject's name, id and folder. */
function withWholeNames(subject: ApprovalSubject, named: NamedSubject): SubjectOnCard {
  const wholeNames: RequestField[] = [];
  if (subject.label !== redactSecretsInText(named.label)) {
    wholeNames.push({ name: `Full ${subject.kind} name`, value: named.label });
  }
  if (subject.id !== redactSecretsInText(named.id)) {
    wholeNames.push({ name: `Full ${subject.kind} id`, value: named.id });
  }
  // The card writes a folder in short form, so any folder is kept whole.
  if (named.place) wholeNames.push({ name: 'Full folder', value: named.place });
  return wholeNames.length > 0 ? { ...subject, wholeNames } : subject;
}

/**
 * Name the thing an action would act on, or answer that it cannot.
 *
 * @param declaration - The action's subject declaration, when it has one.
 * @param input - The parsed input the approval binds to.
 * @returns The named subject, or `undefined` on every failure path.
 * @internal Exported for testing.
 */
export async function resolveApprovalSubject(
  declaration: ApprovalSubjectDeclaration | undefined,
  input: unknown
): Promise<SubjectOnCard | undefined> {
  if (!declaration) return undefined;

  const raw = readApprovalInputPath(input, declaration.field);
  // A non-string id is a caller sending something the schema did not promise.
  // There is nothing to look up and nothing honest to render, so the summary's
  // own rendering of that value stands on its own.
  if (typeof raw !== 'string' || raw.length === 0) return undefined;

  const resolver = resolvers[declaration.kind];
  if (!resolver) return undefined;

  let label: string | undefined;
  try {
    label = await resolver(raw);
  } catch {
    // Naming a subject is a legibility side channel. A registry that is down
    // must never turn an answerable card into a failed tool call.
    return undefined;
  }
  if (!label) return undefined;

  return withWholeNames(
    {
      kind: declaration.kind,
      // Capped and swept exactly as a requester's own display name is, and for the
      // identical reason: both are names an agent can choose for itself.
      label: renderRequesterLabel(label),
      id: renderRequesterLabel(raw),
    },
    { label, id: raw }
  );
}

/**
 * A subject an action named itself (`describeApprovalSubject`): its name and
 * id capped and swept exactly as a resolved one's, since both come from a file
 * an agent can write. The folder is for display only: every control or
 * direction character in it shown as a visible mark, then put in short form
 * (`approvalSubjectPlace`). The approval binds the real folder
 * ({@link describedSubject}), and the write compares that, never this.
 *
 * @param kind - Which kind of thing it is.
 * @param named - Its name, id and, when the card checks it by folder, where it
 *   lives, as an absolute folder the card shows in short form (`approvalSubjectPlace`).
 * @internal Exported for testing.
 */
export function namedSubject(
  kind: ApprovalSubjectKind,
  named: { label: string; id: string; place?: string }
): SubjectOnCard | undefined {
  if (!named.label || !named.id) return undefined;
  const place = named.place
    ? approvalSubjectPlace(revealHiddenApprovalText(named.place), homeForShortFolders())
    : undefined;
  return withWholeNames(
    {
      kind,
      label: renderRequesterLabel(named.label),
      id: renderRequesterLabel(named.id),
      ...(place ? { place } : {}),
    },
    named
  );
}

/** A subject an action names itself: its name, id and, for a folder, where it lives. */
type NamedSubject = { label: string; id: string; place?: string };

/**
 * What an approval is bound to about a subject an action names itself: its id
 * and its real folder as it is, never the card's short form; `null` when none
 * was found.
 */
export type SubjectBinding = { id: string; place: string | null } | null;

/**
 * Name a subject an action describes itself, and what of it the approval is
 * bound to: the agent's id and real folder, not the words on the card, so a
 * yes for one agent never fits a call that reaches another (DOR-5626). A throw
 * or nothing found leaves the card without a name, exactly as an unresolved id
 * does, and binds that.
 *
 * @param kind - Which kind of thing it is.
 * @param describe - The action's own read of its subject.
 */
async function describedSubject(
  kind: ApprovalSubjectKind,
  describe: () => Promise<NamedSubject | undefined>
): Promise<{ subject: SubjectOnCard | undefined; binding: SubjectBinding }> {
  let named: NamedSubject | undefined;
  try {
    named = await describe();
  } catch {
    named = undefined;
  }
  return {
    subject: named ? namedSubject(kind, named) : undefined,
    binding: named ? { id: named.id, place: named.place ?? null } : null,
  };
}

/** The subject parts of a capability, read structurally so this module imports no capabilities. */
interface SubjectDeclaringAction<D, I, C> {
  id: string;
  approvalSubject?: ApprovalSubjectDeclaration;
  describeApprovalSubject?: (deps: D, input: I, context: C) => Promise<NamedSubject | undefined>;
}

/**
 * Refuse, at boot, an action that names its own subject without declaring
 * which kind it is and which field it stands in for.
 *
 * @param action - The capability being registered.
 * @throws When `describeApprovalSubject` comes without `approvalSubject`.
 */
export function assertSubjectDeclared<D, I, C>(action: SubjectDeclaringAction<D, I, C>): void {
  if (action.describeApprovalSubject && !action.approvalSubject) {
    throw new Error(
      `Capability registry: "${action.id}" declares describeApprovalSubject without approvalSubject, which says its kind and the field it names.`
    );
  }
}

/**
 * The subject one call's card names, and, for an action that names its own,
 * what the approval is bound to about it ({@link describedSubject}).
 *
 * @param action - The capability being called.
 * @param deps - Its dependencies.
 * @param input - The parsed input.
 * @param context - Who is calling, as the surface verified it: an action that
 *   names its own subject may name nothing for a caller who may not see it.
 */
export async function subjectOfCall<D, I, C>(
  action: SubjectDeclaringAction<D, I, C>,
  deps: D,
  input: I,
  context: C
): Promise<{ subject: SubjectOnCard | undefined; binding?: SubjectBinding }> {
  const { describeApprovalSubject: describe, approvalSubject } = action;
  if (!describe || !approvalSubject) {
    return { subject: await resolveApprovalSubject(approvalSubject, input) };
  }
  return describedSubject(approvalSubject.kind, () => describe(deps, input, context));
}

/**
 * The display fields a card's sentence reads once a subject resolved, and the
 * one the name stands in for. A declaration with a `folderField` names one
 * agent two ways: the one the call sent is named, and the other, which a call
 * may not also send, is left off rather than read as "not set". With no
 * subject, the fields are the declared ones, unchanged (fail closed to the id).
 *
 * @param action - The action's display-field and subject declarations.
 * @param input - The parsed input the approval binds to.
 * @param resolved - Whether a subject resolved for this call.
 */
export function subjectDisplayFields(
  action: SubjectBearingAction,
  input: unknown,
  resolved: boolean
): { fields: readonly string[] | undefined; subjectField: string | undefined } {
  const declaration = action.approvalSubject;
  const declared = action.approvalDisplayFields;
  if (!resolved || declaration?.folderField === undefined) {
    return { fields: declared, subjectField: declaration?.field };
  }
  const subjectField =
    readApprovalInputPath(input, declaration.field) !== undefined
      ? declaration.field
      : declaration.folderField;
  const sibling = subjectField === declaration.field ? declaration.folderField : declaration.field;
  return { fields: declared?.filter((field) => field !== sibling), subjectField };
}

/**
 * The two fields {@link describeRemainingArguments} reads off an action.
 *
 * Structural rather than an import of `GatedAction`, so the approvals module
 * stays free of any dependency on the capabilities module it is imported BY.
 */
export interface SubjectBearingAction {
  /** The action's declared display fields, in their declared order. */
  approvalDisplayFields?: readonly string[];
  /** Which argument names the target, when the action declares one. */
  approvalSubject?: ApprovalSubjectDeclaration;
}

/**
 * The arguments a CARD still has to say, once it has drawn the subject itself.
 *
 * The counterpart to `describeGatedAttempt`, and the split is the whole point. A
 * notification or an Activity row gets one self-contained sentence, because
 * nothing around them supplies the missing half. A card already draws the title
 * as its heading, the requester on its own line, and — once one resolves — the
 * subject in bold; repeating the sentence underneath then says the title twice
 * and the name twice, in the one place a person is trying to decide something.
 *
 * This is what is LEFT: every declared display field except the subject's,
 * rendered by the same capped, quoted, secret-swept renderer the sentence uses.
 * `undefined` when nothing remains, and the card then shows nothing rather than
 * repeating itself.
 *
 * Only meaningful when a subject actually resolved — the caller checks that.
 * Without one the card falls back to the full summary, which is the rendering
 * exactly as it was before subjects existed.
 *
 * @param action - The action's display-field and subject declarations.
 * @param input - The parsed input the approval binds to.
 * @returns The remaining arguments as one clause, or `undefined`.
 */
export function describeRemainingArguments(
  action: SubjectBearingAction,
  input: unknown
): string | undefined {
  const { fields, subjectField } = subjectDisplayFields(action, input, true);
  return joinSummaryFields(
    summaryFields(input, fields).filter((_pair, i) => fields?.[i] !== subjectField)
  );
}
