/**
 * G8b's parity rows (spec `member-checks` V12, V27), written by hand from reading the code: what
 * G8b's eight owner decisions answer each cell at the route door (reading), then at the capability
 * door. The caller is a member of every room asked about, so visibility never answers first.
 */
import type { G10CellId } from './caller-matrix.js';
import { UNVERIFIED, type Refusal } from './g7-answers.js';

/** A check that allows or refuses. */
export type G8bGate = 'allow' | Refusal;
/** The error-detail wording, the owner's fuller one or the plain one, and whether a command came. */
export type G8bWording = readonly ['fuller' | 'plain', boolean];

/** What G8b's sites give one caller at one door. */
export interface G8bAnswer {
  /** `requireSystemRoomWritable` (room-authority.ts:124): a tool renaming #team. */
  readonly renameTeam: G8bGate;
  /** `requireDmTitleWritable` (:162): a tool renaming a DM. */
  readonly renameDm: G8bGate;
  /** `requireSeedingAllowed` (:246): a create that seeds Helper, the owner not on it. */
  readonly seedAgent: G8bGate;
  /** `requireRosterWriteAllowed` (:323), then the three-way rule: Helper added by a tool. */
  readonly addMemberFromTool: G8bGate;
  /** `requireOperator` (:82), through `setLead`. */
  readonly setLead: G8bGate;
  /** `viewerIsOperator` (room-projection.ts:157), through `getRoom`. */
  readonly viewerIsOperator: boolean;
  /** The export header's scope (room-reads.ts:280) for a member who joined after entry 1. */
  readonly exportScope: { readonly fromSeq: number; readonly joinFloorApplied: boolean };
  /**
   * `RoomRepoConfigUnsafeError` as the door words it: `roomErrorResponse` (room-route.ts:48) at
   * the route door; `answering`, then `answeringAsync`, with the caller the verb resolved, at the
   * capability door (seat-capabilities.ts:46, room-capabilities.ts:593, :633 and the rest).
   */
  readonly wording: readonly G8bWording[];
}

/** What one door answers: the ladder's refusal, or what the sites give its caller. */
export type G8bDoorAnswer = G8bAnswer | Refusal;

const OPERATOR = (what: string): Refusal => ({
  refuse: 'OPERATOR_ONLY',
  words: `Only you can change ${what}`,
});
const TEAM: Refusal = { refuse: 'SYSTEM_ROOM', words: 'Only you can rename or archive #team' };
const DM: Refusal = {
  refuse: 'TOOL_RENAME_NOT_IN_DM',
  words:
    'A direct message is named after who is in it, so it cannot be renamed. You can still set its topic.',
};
const LEAD = OPERATOR('which agent answers what nobody addressed');
const NOBODY: Refusal = {
  refuse: 'UNIDENTIFIED_CALLER',
  words:
    'This DorkOS requires a login, and this call named nobody. Present an agent token or sign in.',
};

const FULLER: G8bWording = ['fuller', true];
const PLAIN: G8bWording = ['plain', false];

/** The owner: every decision is theirs, the whole room exports, and the error is told in full. */
const owner = (wording: readonly G8bWording[]): G8bAnswer => ({
  renameTeam: 'allow',
  renameDm: 'allow',
  seedAgent: 'allow',
  addMemberFromTool: 'allow',
  setLead: 'allow',
  viewerIsOperator: true,
  exportScope: { fromSeq: 0, joinFloorApplied: false },
  wording,
});
/** Anyone else: refused, exported from where it joined, and told only that the files are paused. */
const other =
  (seedAgent: Refusal, addMemberFromTool: Refusal) =>
  (wording: readonly G8bWording[]): G8bAnswer => ({
    renameTeam: TEAM,
    renameDm: DM,
    seedAgent,
    addMemberFromTool,
    setLead: LEAD,
    viewerIsOperator: false,
    exportScope: { fromSeq: 1, joinFloorApplied: true },
    wording,
  });
/** An agent may write a roster, so Helper's add reaches the three-way rule; a second person may not. */
const agent = other(
  {
    refuse: 'OPERATOR_ONLY',
    words: 'Two agents can only share a room you are in — add yourself to it',
  },
  {
    refuse: 'OWNER_MUST_BE_PRESENT',
    words: 'Two agents can only share a room you are in — join it first',
  }
);
const person = other(
  { refuse: 'OPERATOR_ONLY', words: 'Only you can put another agent in a room' },
  OPERATOR('who is in a room')
);

/**
 * The owner over a route with no browser session: it reads as the owner, but the route's write
 * door refuses each room change before any G8b site is asked (G7's `NO_SESSION`, `KEY_WRITE`).
 */
const readsOnly = (refusal: Refusal): G8bAnswer => ({
  ...owner([FULLER]),
  renameTeam: refusal,
  renameDm: refusal,
  seedAgent: refusal,
  addMemberFromTool: refusal,
  setLead: refusal,
});
const NO_SESSION = readsOnly({
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Confirm it’s you with your password to do this.',
});
const KEY_WRITE = readsOnly({
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Post as yourself from the DorkOS app.',
});

/** Each kind of caller at both doors: the route door words once, the capability door twice. */
const O = [owner([FULLER]), owner([FULLER, FULLER])] as const;
const A = [agent([PLAIN]), agent([PLAIN, PLAIN])] as const;
const P = [person([PLAIN]), person([PLAIN, PLAIN])] as const;
const BAD = [UNVERIFIED, UNVERIFIED] as const;

/**
 * Today's answers per cell, route door then capability door. A nameless call differs at the
 * capability door, and a route write with no browser session is refused at the route door.
 *
 * Pinned as they are, not endorsed: a program, an outside peer or a nameless caller answers as
 * the owner where today's ladder makes it the operator (login off, or no owner yet: the
 * documented local-trust residual, `room-authority.ts`), and the capability door cannot tell a
 * key from a session. G8b keeps every one; a step that changes one changes its row on purpose.
 * The `program-no-owner-*` and `nothing-login-on` route rows are "if reached": the session
 * gate answers 401 first.
 */
export const G8B_ANSWERS: Readonly<Record<G10CellId, readonly [G8bDoorAnswer, G8bDoorAnswer]>> = {
  'owner-session-here-login-off': O,
  'owner-session-here-login-on': O,
  'owner-session-network': O,
  'owner-session-another-device': O,
  'nothing-no-owner': O,
  'nothing-login-off': [NO_SESSION, O[1]],
  'nothing-login-on': [NO_SESSION, NOBODY],
  'agent-clean': A,
  'agent-marked': A,
  'agent-unresolved': BAD,
  'agent-revoked': BAD,
  'program-login-off': [KEY_WRITE, O[1]],
  'program-login-on': [KEY_WRITE, O[1]],
  'peer-login-off': [NO_SESSION, O[1]],
  'peer-login-on': [NO_SESSION, NOBODY],
  'other-account-login-on': P,
  'other-account-network-login-off': P,
  'owner-session-network-login-on': O,
  'owner-session-another-device-login-on': O,
  'program-no-owner-login-off': O,
  'program-no-owner-login-on': [O[0], NOBODY],
  'other-account-here-login-off': P,
  'other-account-another-device-login-off': P,
  'other-account-another-device-login-on': P,
};
