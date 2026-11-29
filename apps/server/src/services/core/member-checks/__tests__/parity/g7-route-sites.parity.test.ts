/**
 * G7's parity rows for its hand routes (spec `member-checks` V11, V27): the Direct chats
 * open and read (`routes/direct-chats.ts:42,69`), and the search's session scope and
 * refusal wording (`routes/search.ts:110,120`). For every cell of the caller matrix, today's
 * check and `memberMay` each give the answer `g7-answers.ts` writes down, over the real
 * stores (config, auth, rooms) and the member directory boot wires. The ladder's own
 * refusals come first on both sides; a cell it refuses is also one `memberMay` refuses, so
 * no step can turn a ladder refusal into an allow.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NamedActionName } from '../../named-actions.js';
import { PARITY_CELLS, type ParityCell, type ParityCellId } from './caller-matrix.js';
import {
  DIRECT_CHATS_OPEN,
  DIRECT_CHATS_READ,
  SEARCH_ALL_SESSIONS,
  SEARCH_ERROR_DETAIL,
  memberMayAnswer,
} from './g7-answers.js';
import {
  directChatMember,
  directChatToday,
  ladderRefuses,
  routeMemberMay,
  searchScopeMember,
  searchScopeToday,
  searchWordingMember,
  searchWordingToday,
} from './g7-sites.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

let world: ParityWorld;
beforeAll(() => {
  world = openParityWorld();
});
afterAll(() => closeParityWorld(world));

/** One route decision: its rows, and the two ways of asking it. */
interface RouteSite {
  readonly name: NamedActionName;
  readonly rows: Readonly<Record<ParityCellId, unknown>>;
  readonly today: (cell: ParityCell) => unknown;
  readonly member: (cell: ParityCell) => unknown;
}

const SITES: readonly RouteSite[] = [
  {
    name: 'direct_chats.open',
    rows: DIRECT_CHATS_OPEN,
    today: (cell) => directChatToday(cell, 'direct_chats.open'),
    member: (cell) => directChatMember(cell, 'direct_chats.open'),
  },
  {
    name: 'direct_chats.read',
    rows: DIRECT_CHATS_READ,
    today: (cell) => directChatToday(cell, 'direct_chats.read'),
    member: (cell) => directChatMember(cell, 'direct_chats.read'),
  },
  {
    name: 'search.all_sessions',
    rows: SEARCH_ALL_SESSIONS,
    today: searchScopeToday,
    member: searchScopeMember,
  },
  {
    name: 'rooms.see_error_detail',
    rows: SEARCH_ERROR_DETAIL,
    today: searchWordingToday,
    member: searchWordingMember,
  },
];

describe.each(SITES)('$name', (site) => {
  it.each(PARITY_CELLS)('today: $id', (cell) => {
    // Purpose: fails if today's check answers this cell differently from main, in its
    // decision, code or words.
    enterPosture(world, cell);
    expect(site.today(cell)).toEqual(site.rows[cell.id]);
  });

  it.each(PARITY_CELLS)('memberMay: $id', (cell) => {
    // Purpose: fails if asking the named action gives this cell another decision, code or
    // words than today's check gives it.
    enterPosture(world, cell);
    expect(site.member(cell)).toEqual(memberMayAnswer(site.name, site.rows, cell.id));
  });
});

/** Each route the ladder runs in front of, with its method and access. */
const LADDERED = [
  { name: 'direct_chats.open', method: 'POST', access: 'write' },
  { name: 'direct_chats.read', method: 'GET', access: 'read' },
  { name: 'search.all_sessions', method: 'GET', access: 'read' },
] as const;

describe.each(LADDERED)('$name behind the ladder', ({ name, method, access }) => {
  it.each(PARITY_CELLS)('a cell the ladder refuses, memberMay refuses: $id', (cell) => {
    // Purpose: fails if memberMay would allow a caller the room ladder refuses, so that a
    // step dropping the ladder's call could let it in rather than only change the code.
    enterPosture(world, cell);
    const refused = ladderRefuses(cell, method, access);
    expect(refused && routeMemberMay(cell, method, name)).toBe(false);
  });
});
