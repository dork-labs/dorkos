/**
 * G8a's parity rows (spec `member-checks` V12, V27), written by hand from reading the code: what
 * room visibility, the room list and room search answer each cell at the route door (reading),
 * then at the capability door. Rooms, in order: `joined`, `other`, and two mirrors the caller is
 * in, `mirror-open` (it may read) and `mirror-shut`.
 */
import type { G10CellId } from './caller-matrix.js';
import { UNVERIFIED, type Refusal } from './g7-answers.js';

type Scope = 'all' | Readonly<Record<string, number>>;
/**
 * `seesEveryRoom` (room-visibility.ts:135, its copy :35); `canSee` (:83) and `canList` (:94) per
 * room; whether `listRooms` (room-directory.ts:129) names each, and `searchScope`
 * (room-search.ts:172), before the mirrors and after.
 */
export type Seen = readonly [boolean, Flags, Flags, readonly Flags[], readonly Scope[]];
type Flags = readonly boolean[];
/** What one door answers: the ladder's refusal, or what the sites give its caller. */
export type Door = Seen | Refusal;

const [Y, N] = [true, false];
/** The owner sees and lists every room, but a mirror is never listed and answers for itself. */
const O_LISTS = [Y, Y, N, N];
const O: Seen = [
  Y,
  [Y, Y, Y, N],
  O_LISTS,
  [O_LISTS, O_LISTS],
  ['all', { joined: 0, other: 0, 'mirror-open': 0 }],
];
/** Anyone else: the rooms it is in, from where it joined, and a mirror only where it may read. */
const X_LISTS = [Y, N, N, N];
const X: Seen = [
  N,
  [Y, N, Y, N],
  X_LISTS,
  [X_LISTS, X_LISTS],
  [{ joined: 0 }, { joined: 0, 'mirror-open': 0 }],
];
const NOBODY: Refusal = {
  refuse: 'UNIDENTIFIED_CALLER',
  words:
    'This computer asks for a password, and this call named nobody. Present an agent token, or open DorkOS.',
};

/** Today's answers per cell, route door then capability door; only a nameless call differs. */
export const G8A_ANSWERS: Readonly<Record<G10CellId, readonly [Door, Door]>> = {
  'owner-session-here-login-off': [O, O],
  'owner-session-here-login-on': [O, O],
  'owner-session-network': [O, O],
  'owner-session-another-device': [O, O],
  'nothing-no-owner': [O, O],
  'nothing-login-off': [O, O],
  'nothing-login-on': [O, NOBODY],
  'agent-clean': [X, X],
  'agent-marked': [X, X],
  'agent-unresolved': [UNVERIFIED, UNVERIFIED],
  'agent-revoked': [UNVERIFIED, UNVERIFIED],
  'program-login-off': [O, O],
  'program-login-on': [O, O],
  'peer-login-off': [O, O],
  'peer-login-on': [O, NOBODY],
  'other-account-login-on': [X, X],
  'other-account-network-login-off': [X, X],
  'owner-session-network-login-on': [O, O],
  'owner-session-another-device-login-on': [O, O],
  'program-no-owner-login-off': [O, O],
  'program-no-owner-login-on': [O, NOBODY],
  'other-account-here-login-off': [X, X],
  'other-account-another-device-login-off': [X, X],
  'other-account-another-device-login-on': [X, X],
};
