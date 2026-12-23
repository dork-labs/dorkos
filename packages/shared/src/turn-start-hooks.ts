/**
 * What the space side hands the computer for a turn's start, where a plain field on the start
 * request cannot carry it because it runs while the turn does (spec `computer-side-starts-alone`
 * §5.8, C19): who watches a spin-off's first turn, and a moved chat's starter reservation.
 * Imports nothing: each server space module hands its own in when it loads
 * (`spin-off-startup.ts`, `extensions/boot/carried-starter.ts`), and the computer reads them
 * here, so neither side imports the other. Unwired, each does what it did with no space
 * service running.
 *
 * @module shared/turn-start-hooks
 */

/** What a spin-off's first turn tells the side that waits for it. */
export interface SpinOffStartupObserver {
  /** The turn produced its first output: the spin-off started. */
  started(sessionId: string): void;
  /** The turn is in line for a launch slot: its first-turn clock holds. */
  waitingToStart(sessionId: string): void;
  /** The turn is out of line: its first-turn clock runs again. */
  doneWaiting(sessionId: string): void;
}

/** A moved chat's starter reservation, as the move settles it. */
export interface CarriedStarterReservation {
  /** The chat's turn ended: it no longer counts as launching. */
  settle(): void;
  /** The launch never happened: forget the row entirely. */
  cancel(): void;
  /** The runtime settled on another id for the chat. */
  rekey(toId: string): void;
}

/**
 * Reserve a moved chat's starter: the row saying who started the work it carries on, or
 * `null` when the old chat had none. Throws {@link CarriedStarterTaken} when the new chat
 * already has one.
 */
export type CarriedStarterReserver = (input: {
  sessionId: string;
  parentSessionId: string;
}) => CarriedStarterReservation | null;

/** The new chat already has a starter: the chat changed while the move was being made. */
export class CarriedStarterTaken extends Error {}

/** The hooks a space module hands in, by name. */
export type TurnStartHookName = 'spin-off-observer' | 'carried-starter';

const registered = new Set<TurnStartHookName>();
const warned = new Set<TurnStartHookName>();

/**
 * A hook read before any space module handed it in. A registry filled as modules load fails
 * quietly when one never loads (likely on a computer-only entry), so a miss is said once, out
 * loud, rather than read as "nothing to do" (the D3 lead's condition on C19).
 */
function missed(name: TurnStartHookName): void {
  if (registered.has(name) || warned.has(name)) return;
  warned.add(name);
  console.warn(
    `[turn-start-hooks] ${name} was read but no module handed it in; it does nothing here.`
  );
}

/** Which hooks a space module has handed in, for the boot test. */
export function registeredTurnStartHooks(): ReadonlySet<TurnStartHookName> {
  return registered;
}

let readObserver: () => SpinOffStartupObserver | undefined = () => undefined;
let starterReserver: CarriedStarterReserver = () => null;

/**
 * Hand in who watches a spin-off's first turn, read at each event.
 *
 * @param read - The observer now, or `undefined` while nothing waits.
 */
export function setSpinOffStartupObserver(read: () => SpinOffStartupObserver | undefined): void {
  registered.add('spin-off-observer');
  readObserver = read;
}

/** Who watches a spin-off's first turn now, if anyone. */
export function spinOffStartupObserver(): SpinOffStartupObserver | undefined {
  missed('spin-off-observer');
  return readObserver();
}

/**
 * Hand in the starter reservation a moved chat makes.
 *
 * @param reserver - The reservation the start-work service makes.
 */
export function setCarriedStarterReserver(reserver: CarriedStarterReserver): void {
  registered.add('carried-starter');
  starterReserver = reserver;
}

/** Reserve a moved chat's starter with the wired reserver. */
export const reserveCarriedStarter: CarriedStarterReserver = (input) => {
  missed('carried-starter');
  return starterReserver(input);
};
