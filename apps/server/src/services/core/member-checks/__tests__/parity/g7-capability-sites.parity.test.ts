/**
 * G7's parity rows for its capability sites (spec `member-checks` V11, V27): the work
 * queue's owner-only doors with their wiring (`work-queue-person-capabilities.ts:79`,
 * `work-queue-wiring.ts:268`) and who may see a promise's source chat
 * (`todo-http-capabilities.ts:275`). For every cell of the caller matrix, today's check and
 * `memberMay`, with the member the registry's gate hands the capability, each give the
 * answer `g7-answers.ts` writes down. Also: the matrix itself, and the architect's Q2 cell
 * for the in-person rule.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CapabilityRegistry } from '../../../capabilities/index.js';
import {
  capabilityContextOf,
  PARITY_CELLS,
  type ParityCell,
  type ParityCellId,
} from './caller-matrix.js';
import {
  memberMayAnswer,
  TODOS_SEE_PROMISE_SOURCE,
  WORK_QUEUE_OWNER_ACTION,
} from './g7-answers.js';
import {
  g7Registry,
  promiseSourceMember,
  promiseSourceMemberOf,
  promiseSourceToday,
  promiseSourceTodayOf,
  workQueueMember,
  workQueueToday,
} from './g7-sites.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

let world: ParityWorld;
let registry: CapabilityRegistry;
beforeAll(() => {
  world = openParityWorld();
  registry = g7Registry();
});
afterAll(() => closeParityWorld(world));

/** The cell with this id. */
function cellOf(id: ParityCellId): ParityCell {
  const cell = PARITY_CELLS.find((candidate) => candidate.id === id);
  if (!cell) throw new Error(`No cell ${id}.`);
  return cell;
}

describe('the caller matrix', () => {
  it('names every V27 caller kind once, under ids a table can key by', () => {
    // Purpose: fails if two cells share an id, or a V27 caller kind (among them "login off,
    // no session, an owner exists") is dropped from the matrix.
    const ids = PARITY_CELLS.map((cell) => cell.id);
    expect(new Set(ids).size).toBe(ids.length);
    const has = (match: (cell: ParityCell) => boolean) => PARITY_CELLS.some(match);
    const kind = (cell: ParityCell) => cell.credential.kind;
    expect(has((c) => kind(c) === 'none' && c.ownerExists && !c.loginOn)).toBe(true);
    expect(has((c) => kind(c) === 'none' && !c.ownerExists)).toBe(true);
    expect(has((c) => kind(c) === 'none' && c.loginOn)).toBe(true);
    for (const place of ['this-computer', 'wifi', 'another-device'] as const) {
      expect(has((c) => kind(c) === 'session' && c.place === place)).toBe(true);
    }
    for (const token of ['live', 'revoked', 'unresolved'] as const) {
      expect(has((c) => c.credential.kind === 'agent' && c.credential.token === token)).toBe(true);
    }
    expect(has((c) => c.credential.kind === 'agent' && c.credential.marked === true)).toBe(true);
    expect(
      has((c) => c.credential.kind === 'session' && c.credential.account === 'other' && !c.loginOn)
    ).toBe(true);
    for (const credential of ['key', 'peer'] as const) {
      expect(has((c) => kind(c) === credential && c.loginOn)).toBe(true);
      expect(has((c) => kind(c) === credential && !c.loginOn)).toBe(true);
    }
  });
});

describe('work_queue.owner_action', () => {
  it.each(PARITY_CELLS)('today: $id', async (cell) => {
    // Purpose: fails if the work queue's owner check answers this cell differently from
    // main, in its decision, code or words.
    enterPosture(world, cell);
    expect(await workQueueToday(cell)).toEqual(WORK_QUEUE_OWNER_ACTION[cell.id]);
  });

  it.each(PARITY_CELLS)('memberMay: $id', (cell) => {
    // Purpose: fails if asking work_queue.owner_action gives this cell another decision,
    // code or words than today's owner check.
    enterPosture(world, cell);
    expect(workQueueMember(registry, cell)).toEqual(
      memberMayAnswer('work_queue.owner_action', WORK_QUEUE_OWNER_ACTION, cell.id)
    );
  });
});

describe('todos.see_promise_source', () => {
  it.each(PARITY_CELLS)('today: $id', (cell) => {
    // Purpose: fails if callerIsOwner shows or hides a promise's source chat for this cell
    // differently from main.
    enterPosture(world, cell);
    expect(promiseSourceToday(cell)).toEqual(TODOS_SEE_PROMISE_SOURCE[cell.id]);
  });

  it.each(PARITY_CELLS)('memberMay: $id', (cell) => {
    // Purpose: fails if asking todos.see_promise_source shows or hides the source chat for
    // this cell differently from today.
    enterPosture(world, cell);
    expect(promiseSourceMember(registry, cell)).toEqual(
      memberMayAnswer('todos.see_promise_source', TODOS_SEE_PROMISE_SOURCE, cell.id)
    );
  });

  it('an agent token that did not verify is refused even where the request says owner', () => {
    // Purpose: fails if memberMay showed the source chat to a presented, unresolved agent
    // token whose request facts claim the owner in person, which callerIsOwner refuses on
    // the token alone (the architect's Q2 cell): the directory makes the caller no member.
    const cell = cellOf('agent-unresolved');
    enterPosture(world, cell);
    const { request, ...context } = capabilityContextOf(cell, 'GET');
    if (!request) throw new Error('The HTTP mount always hands request facts.');
    const claimed = { ...context, request: { ...request, accountOwner: true } };
    expect(claimed.agentIdentityPresented).toBe(true);
    expect(claimed.identity).toBeUndefined();
    expect(promiseSourceTodayOf(claimed)).toBe('no-source');
    expect(promiseSourceMemberOf(registry, claimed)).toBe('no-source');
  });
});
