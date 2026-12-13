/**
 * How mini apps reach the core's watches (spec `one-wake-and-watchers` §7):
 * one port, set once at startup from the run record's wake store, and read by
 * `ctx.wakes`, the open-call table and the removal of a mini app.
 *
 * The wake store lives on the space side (`services/runs/wakes`), which this
 * domain may not import, so startup hands in what a mini app may ask of it.
 *
 * - **Set once.** A second set throws: nothing can swap the store a mini app's
 *   watches are saved in after boot.
 * - **Fails closed while unset.** Every reader gets `undefined` and refuses:
 *   no watch is made, fired or listed, and no call is tied to a run.
 *
 * @module services/extensions/wakes/wake-port
 */
import type {
  NewWakeRegistration,
  WakeFireAnswer,
  WakeFireInput,
  WakeListFilter,
  WakeRegistration,
} from '../../runs/wakes/wake-store.js';

/**
 * How a registration's run was bound to its tool call. `live-run`: the chat's
 * live run when the call opened, still live at `register` (until step 6's C10,
 * DOR-4926, binds each call to its own run, `call-run`).
 */
export interface WakeRunBinding {
  runId: string;
  how: 'live-run';
}

/** What a mini app's watches may ask of the core. */
export interface ExtensionWakesPort {
  /**
   * Make a registration. Its `sessionId` is the one the surface bound the
   * tool call to; the port resolves it to the chat's own key before saving,
   * records the run, and writes the audit line naming how the run was bound.
   */
  register(input: NewWakeRegistration, binding: WakeRunBinding): WakeRegistration;
  /** Fire one; saved before it answers. */
  fire(input: WakeFireInput): Promise<WakeFireAnswer>;
  /** Stop one the mini app holds (`cancelled` by `app`); its chat is told once. */
  cancel(registrationId: string, extensionId: string): WakeRegistration;
  /** One registration the mini app holds, or `undefined`. */
  get(registrationId: string, extensionId: string): WakeRegistration | undefined;
  /** The mini app's registrations, newest first. */
  list(filter: WakeListFilter & { extensionId: string }, limit: number): WakeRegistration[];
  /** End every active registration the mini app holds (`app_removed`), telling each chat once. */
  endForRemovedApp(extensionId: string): number;
  /** The id of the chat's live run, read from the run record, or `undefined`. */
  liveRunOf(sessionId: string): string | undefined;
}

/** One port slot: {@link WakesPortSlot.set} once, {@link WakesPortSlot.get} any time. */
export interface WakesPortSlot {
  /**
   * Put the port in, once.
   *
   * @throws Error when a port is already set.
   */
  set(port: ExtensionWakesPort): void;
  /** The port, or `undefined` before startup set it: callers refuse then. */
  get(): ExtensionWakesPort | undefined;
}

/**
 * A fresh, empty slot. The server uses {@link extensionWakes}; tests build their own.
 *
 * @internal Exported for testing.
 */
export function createWakesPortSlot(): WakesPortSlot {
  let held: ExtensionWakesPort | undefined;
  return {
    set(port) {
      if (held) throw new Error('The wake port is already set. It is set once, at startup.');
      held = port;
    },
    get: () => held,
  };
}

/** The server's one wake port slot, set by startup. */
export const extensionWakes: WakesPortSlot = createWakesPortSlot();
