/**
 * `ctx.wakes`: ask DorkOS to wake the chat that called your tool when
 * something happens (spec `one-wake-and-watchers` §7.2).
 *
 * Only a mini app whose server half runs on its own (`runtime: "subprocess"`)
 * and declares `allow.wakes: true` has it; for every other one `ctx.wakes` is
 * `undefined`. A watch is registered inside a call to one of your tools marked
 * `registersWatches: true`, by that call's `callId`; the chat is DorkOS's to
 * know, and none of these shapes ever names it.
 *
 * Every shape here is plain data.
 *
 * @module wakes
 */

/** A watch's state. `active` is the only one that can still fire. */
export type WakeState = 'active' | 'fired' | 'expired' | 'cancelled' | 'ended';

/** What ended a watch, or `null` while it is active. */
export type WakeEndedBy =
  'fire' | 'deadline' | 'agent' | 'person' | 'app' | 'app_removed' | 'chat_gone' | null;

/** What {@link WakesApi.register} takes. */
export interface WakeRegisterInput {
  /** The `callId` of the tool call you are answering (`ExtensionToolCall.callId`). */
  callId: string;
  /** 1 to 80 characters, one line: what a person reads, e.g. "PR #123 in acme/site". */
  label: string;
  /** What it watches, as an entity reference, e.g. `acme/site#123`. Kept only when it parses. */
  watches?: string;
  /** The deadline, epoch ms. Seven days by default; at least a minute away, at most thirty days. */
  notAfter?: number;
  /** End the watch after its first fire. Default `false`. */
  once?: boolean;
}

/** What {@link WakesApi.fire} takes. */
export interface WakeFireInput {
  /** A watch you registered. */
  registrationId: string;
  /**
   * Your id for this change: `[A-Za-z0-9._:-]{1,128}`, not starting `dorkos.`.
   * The same change must always get the same id; the same id twice is one wake.
   */
  eventId: string;
  /** What the agent reads, 1 to 20,000 characters. DorkOS marks it as outside words. */
  text: string;
  /** The last event: end the watch with this fire. */
  final?: boolean;
}

/** A watch, as your mini app sees it. It never names the chat. */
export interface WakeRegistration {
  id: string;
  label: string;
  watches: string | null;
  state: WakeState;
  endedBy: WakeEndedBy;
  /** The deadline, epoch ms. */
  notAfter: number;
  once: boolean;
  fireCount: number;
  /** ISO 8601. */
  createdAt: string;
}

/** What a fire answers: `saved` for a new wake, `repeat` for an event id this watch already fired. */
export interface WakeFireResult {
  status: 'saved' | 'repeat';
  fireId: string;
}

/** Why `ctx.wakes` refused. */
export type WakeErrorCode =
  | 'not_allowed'
  | 'call_ended'
  | 'call_used'
  | 'not_a_watch_tool'
  | 'no_chat'
  | 'chat_not_wakeable'
  | 'limit_reached'
  | 'not_found'
  | 'ended'
  | 'rate_limited'
  | 'invalid_input';

/**
 * A refusal from `ctx.wakes`. Match on `code`, not `instanceof`: a bundle
 * carries its own copy of this class. Nothing was saved or changed.
 */
export class WakeError extends Error {
  /**
   * Refuse with a code and plain words.
   *
   * @param code - Why it was refused.
   * @param message - What was wrong, in plain words.
   */
  constructor(
    readonly code: WakeErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'WakeError';
  }
}

/** `ctx.wakes`: wake the chat that called your tool when something happens. */
export interface WakesApi {
  /**
   * Register a watch for the chat whose call you are answering. Only inside a
   * call to a tool marked `registersWatches`, once per call.
   */
  register(input: WakeRegisterInput): Promise<WakeRegistration>;
  /** Fire a watch you hold. Saved before it answers, so record "fired" only after it does. */
  fire(input: WakeFireInput): Promise<WakeFireResult>;
  /** Stop a watch you hold. Its chat is told once. One already ended answers as it is. */
  cancel(input: { registrationId: string }): Promise<WakeRegistration>;
  /** Your watches, newest first, at most 500. */
  list(input?: {
    state?: WakeState;
    registrationIds?: readonly string[];
  }): Promise<WakeRegistration[]>;
}
