/**
 * One thing that needs the operator, in the one shape every surface reads it in
 * (spec `sidebar-now-today-library` §A1, BC-5).
 *
 * Before this, "what needs me?" was answered twice from two different slices —
 * `features/approvals` for the permission queue and `features/dashboard-attention`
 * for the heuristics — and the sidebar is allowed to import neither. Normalizing
 * here is the FSD fix and the de-duplication in the same move: the entity owns
 * the shape, the feature slices keep their own surfaces.
 *
 * @module entities/attention/model/attention-signal
 */

/**
 * Every kind of thing that may be waiting on the operator (BC-5). Four of them
 * are blockages — what the phone's Home cards and the home surface draw; the
 * other two are counted by the Inbox only.
 *
 * An allowlist, not a filter over an exclusion list. Mentions, DMs, unread
 * channels, automated-session activity and update-ready notices have no member
 * here, so no future branch can add one by widening a condition — it would have
 * to widen this union first, and that is a review conversation.
 *
 * **Two of the four changed in DOR-1391, and both changes were about honesty.**
 * `idle-timeout` left: "this session went quiet" is a guess about somebody's
 * afternoon, not a blockage, and a row that asks for attention on a heuristic
 * teaches a person to stop reading the list. `schedule-approval`
 * arrived: an agent that proposes a schedule through `tasks_create` never arms
 * it (DOR-504), so a person saying yes or no is the only thing that can make it
 * run. That is a blockage by every definition the other three meet, and it used
 * to be composed on beside this list by every surface that needed both.
 *
 * `extension-approval` (DOR-2517) is an installed extension waiting for a
 * person to turn it on. It is a member of the vocabulary so the Inbox
 * popover's waiting queue can count it in the same words, but it is NOT a
 * blockage: nothing is stopped while it waits, and its notification tier is
 * `notable`, never `blocking`. {@link deriveAttentionSignals} never emits it —
 * see {@link HeadsUpSignalKind}, the four blockages.
 *
 * `connection-confirmation` (DOR-3271) is a connection paused until its owner
 * confirms the `env:`/`keychain:` settings it sends. Only the owner can answer
 * it, so it counts toward the badge, but it is about a connection, not a
 * session, so it has no row in a list drawn one session at a time.
 *
 * `owner-made-question` (spec `fewer-asks` §7.3) is the one-time "Which of
 * these agents did you make?" question. Counted by the Inbox only.
 *
 * `owner-made-moved` is the notice that marked agents moved, so their marks
 * stopped counting: one item however many moved. Counted by the Inbox only.
 */
export type AttentionSignalKind =
  | 'permission-prompt'
  | 'question'
  | 'error'
  | 'schedule-approval'
  | 'extension-approval'
  | 'extension-decision'
  | 'connection-confirmation'
  | 'browser-handoff'
  | 'schedule-failure'
  | 'security-update'
  | 'owner-made-question'
  | 'owner-made-moved';

/**
 * A security fix on offer for an installed package (DOR-3069) is counted by the
 * Inbox only: it is about a package, not a session.
 *
 * Repeated schedule failures are counted by the Inbox only. Their source is
 * durable run health; a success removes them without a separate dismiss state.
 *
 * The four blockages: every kind but the two an extension raises. The name is
 * historical — the sidebar's Heads up zone that first drew them is gone
 * (DOR-3092). `extension-decision` (spec `flow-multiproject` §7.5) is counted
 * in the Inbox, but it is about a project, not a session, so it has no row in
 * a list drawn one session at a time.
 */
export type HeadsUpSignalKind = Exclude<
  AttentionSignalKind,
  | 'extension-approval'
  | 'extension-decision'
  | 'connection-confirmation'
  | 'browser-handoff'
  | 'schedule-failure'
  | 'security-update'
  | 'owner-made-question'
  | 'owner-made-moved'
>;

/**
 * One blockage, normalized.
 *
 * Everything here is a fact about the blockage rather than a rendering of it:
 * no icon, no colour, no relative time. `since` is the instant it started
 * waiting, and whoever draws it decides whether that becomes "9m" or nothing at
 * all — the sidebar's standing rule is that a relative timestamp never enters
 * its model (`contributing/sidebar-model.md`).
 */
export interface AttentionSignal {
  /**
   * Stable id of the blockage.
   *
   * Stable across polls and re-renders, because it is what "already seen" is
   * keyed by (`features/notifications`'s arrival watch) and what React lists
   * rows by. Namespaced per source (`approval:…`, `blocked:…`, `error:…`,
   * `schedule:…`) so two sources can never mint the same id for different
   * things.
   */
  id: string;
  /** Which of the four blockages this is. Drives the priority order (BC-6). */
  kind: HeadsUpSignalKind;
  /** Who needs you — the agent's name where there is one, else what asked. */
  primary: string;
  /** What it needs, printed after `›`. Absent when there is nothing to add. */
  secondary?: string;
  /** When it started waiting, ISO-8601. Oldest first within a tier (BC-6). */
  since: string;
  /** Where clicking it goes — the approval, the question, the wedged session. */
  deepLink: string;
  /**
   * Listed, but nothing waits on it, so it never knocks: a schedule held at Full
   * autonomy (DOR-3425).
   */
  quiet?: boolean;
  /** The agent this is about, when there is a face to draw. */
  agentPath?: string;
}
