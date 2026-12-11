/** Default port for the DorkOS server. */
export const DEFAULT_PORT = 4242;

/**
 * The problem codes every `/api/marketplace` call answers with, as a 503 whose
 * `detail` is one sentence to show, while the marketplace is not running on this computer
 * (DOR-4777): Relay was turned off, or something it needs failed to start.
 * The server's stand-in (`routes/marketplace-off.ts`) sends them and the CLI
 * reads them, so neither keeps its own copy.
 */
export const MARKETPLACE_OFF_CODES = {
  /** Relay (agent messaging) is turned off. */
  NEEDS_RELAY: 'marketplace_needs_relay',
  /** Relay was on, but extensions or Relay failed to start. */
  NOT_STARTED: 'marketplace_not_started',
} as const;

/**
 * SDK-internal tool names used by the Claude Agent SDK.
 * These are used for identifying special tool behaviours during transcript parsing.
 */
export const SDK_TOOL_NAMES = {
  /** Interactive question-and-answer tool for human input. */
  ASK_USER_QUESTION: 'AskUserQuestion',
  /** Skill expansion tool — injects a slash command prompt. */
  SKILL: 'Skill',
} as const;

/**
 * The width one slot of the composer's status line is priced at, in characters.
 *
 * The line's width budget counts slots, and a count only holds while every slot is
 * about one size. Below the line's widest density tier every value is cut to this
 * bound with an ellipsis; at the widest tier only the model item is, so a longer
 * value there spends more width than the budget charged for it (DOR-461).
 *
 * Lives here rather than in the client because it is a **contract with runtime
 * authors**, not a private UI detail. Model display names come from each runtime's
 * account-aware catalog and are bounded on the way out instead of rejected, which
 * is what this number is for. Not everything DorkOS writes fits it: shipped
 * permission-mode labels reach 18 characters (`'Bypass permissions'`), so this is
 * a price rather than a guarantee.
 *
 * 13 is the width of the longest asserted DorkOS-authored name (`Claude Code` in
 * the client's runtime descriptors). Deliberately counted in characters, not
 * pixels: the composer's `text-xs` is 1.25× larger below 768px and scales again
 * with `--user-font-scale`, so a pixel ceiling would be a lie at exactly the widths
 * that matter.
 */
export const STATUS_VALUE_MAX_CHARS = 13;

/**
 * The normalized reasoning-effort ladder, lowest to highest.
 *
 * Exactly OpenAI's six variants ∪ Anthropic's `max` — the union, not a DorkOS
 * invention, so every runtime maps INTO it rather than the other way round. It
 * lives in this dependency-free module because two schema files need it and they
 * sit on opposite sides of one import edge: `schemas.ts` builds `EffortLevelSchema`
 * from it, and `config-schema.ts` builds the per-runtime `defaultEffort` leaves
 * from it. Importing one from the other would close a load-time cycle
 * (`schemas.ts` already imports `config-schema.ts`), and copying the list into
 * both is how the enum silently forks.
 *
 * Not every runtime honors every rung: claude-code and codex clamp `none`/`minimal`
 * differently (documented at both clamp sites), and OpenCode's API accepts no
 * effort at all. Those are mapping decisions at the adapter edge, never a reason
 * to fork the ladder.
 */
export const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'max', 'xhigh'] as const;

/**
 * Shortest gap between two fan-outs that exist only to report a NEW tool
 * (`SessionStatus.activity`).
 *
 * A busy turn starts tools several times a second, and every fan-out here
 * becomes an SSE frame on every connected client, for every session in the
 * fleet. Two seconds is slow enough that the wire cost is a rounding error and
 * fast enough that a person watching a sidebar sees the row change while the
 * tool is still running.
 *
 * It throttles NEW activity only. Clearing one is never delayed — see
 * `SessionStateProjector.ingest` on the server.
 */
export const ACTIVITY_FANOUT_THROTTLE_MS = 2_000;

/**
 * The error code of a turn the runtime refused before the message reached the
 * agent (DOR-2994): nothing ran, and the turn settles `failed` with the
 * error's words as the reason. A room reads it to tell a refused turn from one
 * that ran.
 */
export const TURN_NOT_STARTED_CODE = 'turn_not_started';

/**
 * How long an in-session capability approval may HOLD before it degrades to
 * the `approval_required` poll payload.
 *
 * Ten minutes: a UX and turn-budget choice, not an SDK ceiling. The server's
 * `capability-approval-hold.ts` module TSDoc records what was once believed to
 * bound this (60s) and why that was wrong. It lives here, with no dependencies,
 * because the computer side sizes each runtime's DorkOS tool timeout from it
 * (spec `computer-side-starts-alone` §5.1, C11) and the space side holds to it.
 */
export const CAPABILITY_APPROVAL_HOLD_CAP_MS = 10 * 60_000;

/**
 * How long one `connectors.request_connection` call holds open waiting for the
 * person's answer before it returns the still-open request. Every runtime's
 * ceiling for one DorkOS tool call is derived from this and
 * {@link CAPABILITY_APPROVAL_HOLD_CAP_MS}, so a held call never times out on the
 * agent's side before the person could answer. Past the hold nothing is lost:
 * the answer reaches the agent's chat as a follow-up when the person gives it.
 */
export const CONNECTOR_REQUEST_LIVE_HOLD_MS = 10 * 60_000;
