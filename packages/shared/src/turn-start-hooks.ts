/**
 * What the space side hands the computer for a turn's start, where a plain field on the start
 * request cannot carry it because it runs while the turn does (spec `computer-side-starts-alone`
 * §5.8, C19): who watches a spin-off's first turn, and a moved chat's starter reservation.
 * Imports only types: each server space module hands its own in when it loads
 * (`spin-off-startup.ts`, `extensions/boot/carried-starter.ts`), and the computer reads them
 * here, so neither side imports the other. Unwired, each does what it did with no space
 * service running.
 *
 * @module shared/turn-start-hooks
 */
import type { ProtectedHandoffCarry, RequiredRoomLaunch } from './turn-start-carries.js';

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
export type TurnStartHookName =
  'spin-off-observer' | 'carried-starter' | 'required-launches' | 'chat-birth-sources';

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

// A room seat's required launch (§5.8, C19). The rooms store hands itself in when it loads
// (`rooms/reseat/required-launch-store.ts`); the runtime registry opens it over the app database
// and the computer reads it through `RequiredLaunchAuthority`. The database type is the caller's,
// so this file names no database. Nothing handed in never means unconstrained: reads throw.

/** A failed room chat an earlier process recorded, as a later process restores it. */
export interface FailedSeatRestore {
  dispatchId: string;
  entryId: string;
  root: string;
  inference: 'credits' | 'own-account';
  billing: 'subscription' | 'per-token';
  /** The failed turn's carry, its level joined into the ceiling. */
  carry: ProtectedHandoffCarry & {
    permissionCeiling: NonNullable<ProtectedHandoffCarry['permissionCeiling']>;
  };
}

/** The required-launch reads a turn's start and launch make, over one database. */
export interface RequiredLaunchAuthority {
  /** The restriction on a chat, or `null` when it has none. */
  forSession(sessionId: string): RequiredRoomLaunch | null;
  /** Whether this process's current dispatch owns the chat's pending attempt. */
  hasOwnedAttempt(sessionId: string): boolean;
  /** Failed room chats an earlier process recorded; absent means none can be restored. */
  readonly failures?: {
    restore(sessionId: string, now?: number): FailedSeatRestore | null;
  };
}

/** What the rooms side hands in, over its database type `D`. */
export interface RequiredLaunchSource<D> {
  /** The authority over this database; a new one owns no pending attempt. */
  open(db: D): RequiredLaunchAuthority;
  /** The restriction on a chat, read inside the caller's transaction. */
  forSessionIn(tx: D, sessionId: string): RequiredRoomLaunch | null;
  /** Move a chat's restriction to its new id inside the caller's transaction (a rekey). */
  rekeyIn(tx: D, from: string, to: string): void;
  /** Whether a room seat holds the chat, or a retired seat named it, read inside the caller's transaction. */
  roomHoldsSessionIn(tx: D, sessionId: string): boolean;
}

const UNAVAILABLE = 'Recovery launch storage is unavailable.';
let launchSource: RequiredLaunchSource<never> | undefined;

/**
 * Hand in the rooms side's required launches. The last one handed in wins.
 *
 * @param source - The source the rooms store builds.
 */
export function provideRequiredLaunches<D>(source: RequiredLaunchSource<D>): void {
  registered.add('required-launches');
  launchSource = source as RequiredLaunchSource<never>;
}

/**
 * The authority over a database, or `undefined` when nothing was handed in.
 *
 * @param db - The database the registry was given.
 */
export function openRequiredLaunches<D>(db: D): RequiredLaunchAuthority | undefined {
  return (launchSource as RequiredLaunchSource<D> | undefined)?.open(db);
}

/**
 * The authority a registry opened. Throws when none is open.
 *
 * @param authority - What {@link openRequiredLaunches} returned, if it ran.
 */
export function requireOpen(
  authority: RequiredLaunchAuthority | undefined
): RequiredLaunchAuthority {
  if (!authority) throw new Error(UNAVAILABLE);
  return authority;
}

/**
 * The restriction on a chat, read inside the caller's transaction. Throws when nothing was
 * handed in.
 *
 * @param tx - The caller's transaction.
 * @param sessionId - The chat to read.
 */
export function requiredLaunchIn<D>(tx: D, sessionId: string): RequiredRoomLaunch | null {
  if (!launchSource) throw new Error(UNAVAILABLE);
  return (launchSource as RequiredLaunchSource<D>).forSessionIn(tx, sessionId);
}

/**
 * Move a chat's restriction to its new id, inside the caller's transaction: a rekey's space
 * half, so the computer's rekey names no room table. Throws when nothing was handed in.
 *
 * @param tx - The caller's transaction.
 * @param from - The id the chat was known by.
 * @param to - Its new id.
 */
export function rekeyRequiredLaunchIn<D>(tx: D, from: string, to: string): void {
  if (!launchSource) throw new Error(UNAVAILABLE);
  (launchSource as RequiredLaunchSource<D>).rekeyIn(tx, from, to);
}

/**
 * Whether a room seat holds the chat, or a retired seat named it, inside the caller's
 * transaction. Throws when nothing was handed in, so an unwired read never says "free".
 *
 * @param tx - The caller's transaction.
 * @param sessionId - The chat to read.
 */
export function roomHoldsSessionIn<D>(tx: D, sessionId: string): boolean {
  if (!launchSource) throw new Error(UNAVAILABLE);
  return (launchSource as RequiredLaunchSource<D>).roomHoldsSessionIn(tx, sessionId);
}

// The space rows a chat's birth re-reads as race guards inside the launch's own transaction
// (§5.8, C19): the agent registration, the room seat and its author, a chat message's receipt,
// and a person draft's saved source. The rooms side hands its reads in when it loads
// (`rooms/reseat/chat-birth-sources.ts`); the computer calls them synchronously with its
// transaction, typed `D` here so this file names no database. Nothing handed in fails closed.

/** A registered agent, as a chat's birth checks it. */
export interface BirthAgentRow {
  id: string;
  projectPath: string;
  registeredAt: string;
  runtime: string;
}

/** A room seat: the chat an agent holds in a room, and when it took it. */
export interface BirthRoomSeatRow {
  sessionId: string;
  createdAt: string;
}

/** A room author, as a seat's birth checks it. */
export interface BirthAuthorRow {
  kind: string;
  naturalKey: string;
  retiredAt: string | null;
}

/** A chat message's receipt, as the chat it starts checks it. */
export interface BirthChatReceiptRow {
  toSessionId: string;
  fromSessionId: string;
  fromAgentPath: string;
  queueMessageId: string | null;
  deliveryRoute: 'chat' | 'seat';
}

/** A person draft's saved source: the place or agent the person picked before its first turn. */
export interface DraftSourceRow {
  sessionId: string;
  ownerId: string;
  sourceKind: 'person-location' | 'person-agent';
  locationId: string | null;
  registeredAgentId: string | null;
  sourcePath: string;
  sourceCreatedAt: string;
}

/** The space reads and writes a chat's birth makes, inside the caller's transaction `D`. */
export interface ChatBirthSources<D> {
  /** The registered agent `agentId`, if any. */
  agent(tx: D, agentId: string): BirthAgentRow | undefined;
  /** Whether a room seat holds the chat `sessionId`. */
  sessionHasRoomSeat(tx: D, sessionId: string): boolean;
  /** The seat `authorId` holds in `roomId`, if any. */
  roomSeat(tx: D, roomId: string, authorId: string): BirthRoomSeatRow | undefined;
  /** The room author `authorId`, if any. */
  author(tx: D, authorId: string): BirthAuthorRow | undefined;
  /** The chat message receipt `receiptId`, if any. */
  chatReceipt(tx: D, receiptId: string): BirthChatReceiptRow | undefined;
  /** The saved source of the person draft `sessionId`, if any. */
  draftSource(tx: D, sessionId: string): DraftSourceRow | undefined;
  /** Save a person draft's source; returns the rows written. */
  recordDraftSource(tx: D, row: DraftSourceRow): number;
  /** Forget a person draft's source once it binds; returns the rows removed. */
  retireDraftSource(tx: D, sessionId: string): number;
  /** Give the new chat `to` the connected-app choices made for the chat it continues. */
  carryConnectionChoices(tx: D, fromIds: string[], to: string): void;
  /** Take those choices back from a new chat that never started. */
  dropConnectionChoices(tx: D, sessionId: string): void;
}

let birthSources: ChatBirthSources<never> | undefined;

/**
 * Hand in the space reads a chat's birth makes. The last one handed in wins.
 *
 * @param source - The reads the rooms side builds.
 */
export function provideChatBirthSources<D>(source: ChatBirthSources<D>): void {
  registered.add('chat-birth-sources');
  birthSources = source as ChatBirthSources<never>;
}

/** The space reads a chat's birth makes. Throws when nothing was handed in. */
export function chatBirthSources<D>(): ChatBirthSources<D> {
  if (!birthSources) throw new Error('Chat birth sources are unavailable.');
  return birthSources as ChatBirthSources<D>;
}
