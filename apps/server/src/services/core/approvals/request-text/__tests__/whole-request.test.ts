/**
 * Where a card's request text is, from raising the card to spending its yes: on the card only when
 * the card shows all of it, else kept beside it, and never a yes for a text nobody can read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approvals as approvalsTable, eq } from '@dorkos/db';
import { APPROVAL_FULL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../approval-service.js';
import { readFullDetail } from '../../approval-storable.js';
import type { ApprovalRequestInput } from '../../approval-request-input.js';
import type { WholeRequest } from '../whole-request.js';
import { approvalStepUpHash } from '../../model/approval-step-up-binding.js';

const BINDING = { capabilityId: 'files.write', inputHash: 'made-up-hash' };
const LONG = 'made-up words '.repeat(30);
const HEX = 'f3a9c1d47b8e5026aa11bb22cc33dd44';

let db: ReturnType<typeof createTestDb>;
let service: ApprovalService;
beforeEach(() => {
  db = createTestDb();
  service = new ApprovalService(db);
});

const ask = (wholeRequest: WholeRequest | undefined, card: Partial<ApprovalRequestInput> = {}) =>
  service.request({
    ...BINDING,
    summary: 'Save a note',
    wholeRequest: wholeRequest as WholeRequest,
    ...card,
  });
const rowOf = (id: string) =>
  db.select().from(approvalsTable).where(eq(approvalsTable.id, id)).get()!;
const partsOf = (id: string) => {
  const read = readFullDetail(db, id, true);
  return read?.kind === 'fields' ? read.fields : undefined;
};

/** One JSON part of exactly `length` characters, as the column holds it. */
const requestOfLength = (length: number): WholeRequest => {
  const around = JSON.stringify([{ name: 'text', value: '' }]).length;
  return { arguments: { text: 'x '.repeat(length).slice(0, length - around) } };
};

describe('where the request text is', () => {
  const sentence = {};
  it.each<[string, WholeRequest, Partial<ApprovalRequestInput>, string]>([
    ['no arguments', { arguments: {} }, {}, 'on-card'],
    ['short values the sentence lists', { arguments: { a: 'b', n: 1 }, sentence }, {}, 'on-card'],
    ['the detail, whole', { arguments: { text: LONG } }, { detail: LONG }, 'on-card'],
    ['a value the sentence cuts', { arguments: { a: LONG }, sentence }, {}, 'stored'],
    ['a short value with a long hex run', { arguments: { a: `b ${HEX}` }, sentence }, {}, 'stored'],
    ['a detail with a long hex run', { arguments: { text: HEX } }, { detail: HEX }, 'stored'],
    ['a list the sentence counts', { arguments: { a: ['b'] }, sentence }, {}, 'stored'],
    [
      'an argument left off',
      { arguments: { a: 1, b: 2 }, sentence: { fields: ['a'] } },
      {},
      'stored',
    ],
    ['a value with a hidden character', { arguments: { a: 'b\u200Bc' }, sentence }, {}, 'stored'],
    ['a sentence nothing is known about', { arguments: { a: 'b' } }, {}, 'stored'],
    ['a summary cut for storage', { arguments: {} }, { summary: LONG.repeat(5) }, 'stored'],
    ['a detail cut for storage', { arguments: {} }, { detail: LONG.repeat(80) }, 'stored'],
    [
      'other text the card cut',
      { arguments: {}, besides: [{ name: 'Full details', value: LONG }] },
      {},
      'stored',
    ],
    ['a setup text', { arguments: {}, needs: { name: 'Setup text', text: 'rules' } }, {}, 'stored'],
    ['exactly the limit', requestOfLength(APPROVAL_FULL_DETAIL_MAX_LENGTH), {}, 'stored'],
  ])('%s', (_what, whole, card, where) => {
    const ticket = ask(whole, card);
    expect(service.getPending(ticket.approvalId)?.requestText).toBe(where);
    expect(rowOf(ticket.approvalId).fullDetail === null).toBe(where === 'on-card');
    // From the card to its use: a yes, then the token.
    expect(service.getPending(ticket.approvalId)?.cannotAllow).toBeUndefined();
    expect(service.grant(ticket.approvalId)).toBeUndefined();
    expect(service.consume(ticket.token, BINDING).outcome).toBe('granted');
  });

  it.each<[string, WholeRequest | undefined, string]>([
    ['one over the limit', requestOfLength(APPROVAL_FULL_DETAIL_MAX_LENGTH + 1), 'too-long'],
    [
      'a setup card with no text',
      { arguments: {}, needs: { name: 'Setup text', text: ' ' } },
      'missing',
    ],
    ['a card that says nothing about its request', undefined, 'missing'],
  ])('%s can only be declined, on the card, at the yes and at the token', (_what, whole, where) => {
    const ticket = ask(whole);
    expect(service.getPending(ticket.approvalId)).toMatchObject({
      requestText: where,
      cannotAllow: true,
    });
    expect(rowOf(ticket.approvalId).fullDetail).toBeNull();
    expect(service.grant(ticket.approvalId)).toBe('incomplete');
    // A yes already on the row does not run it either.
    db.update(approvalsTable)
      .set({ state: 'granted' })
      .where(eq(approvalsTable.id, ticket.approvalId))
      .run();
    expect(service.consume(ticket.token, BINDING).outcome).not.toBe('granted');
  });

  it('refuses a yes on a card stored with no record of where its text is', () => {
    const ticket = ask({ arguments: {} });
    db.update(approvalsTable)
      .set({ requestText: null })
      .where(eq(approvalsTable.id, ticket.approvalId))
      .run();
    expect(service.getPending(ticket.approvalId)?.cannotAllow).toBe(true);
    expect(service.grant(ticket.approvalId)).toBe('incomplete');
    expect(service.deny(ticket.approvalId)).toBeUndefined();
  });

  it('keeps every argument, one left off the card too, and the whole of what was cut', () => {
    const detail = LONG.repeat(80);
    const { approvalId } = ask(
      { arguments: { shown: 'a', left: 'off' }, sentence: { fields: ['shown'] } },
      { detail }
    );
    expect(partsOf(approvalId)).toEqual([
      { name: 'shown', value: 'a' },
      { name: 'left', value: 'off' },
      { name: 'Full details', value: detail },
    ]);
  });
});

describe('a long hex run', () => {
  const command = `git show ${HEX}`;
  const inList = () => JSON.stringify(service.listPending(true));

  it.each<[string, WholeRequest, Partial<ApprovalRequestInput>, string]>([
    [
      'a short prompt',
      { arguments: { prompt: command }, sentence: {} },
      { summary: `prompt: "${command}"` },
      'prompt',
    ],
    [
      'an MCP server’s argument',
      { arguments: { connection: { command: 'npx', args: ['garden-server', HEX] } }, sentence: {} },
      { summary: `Add a server, ${HEX}` },
      'connection',
    ],
    [
      'a setup text',
      { arguments: {}, needs: { name: 'Setup text', text: command } },
      { detail: command },
      'Setup text',
    ],
  ])('in %s is the person’s to read, and hidden in the list', (_what, whole, card, name) => {
    const { approvalId } = ask(whole, card);
    expect(service.getPending(approvalId)?.requestText).toBe('stored');
    expect(partsOf(approvalId)?.find((part) => part.name === name)?.value).toContain(HEX);
    expect(readFullDetail(db, approvalId, false)).toBeUndefined();
    expect(inList()).toContain('(hidden)');
    expect(inList()).not.toContain(HEX);
  });

  it('in a connected app’s call stays hidden', () => {
    const { approvalId } = ask({ arguments: { text: HEX }, rules: 'connected-app' });
    expect(partsOf(approvalId)).toEqual([{ name: 'text', value: '(hidden)' }]);
  });
});

describe('when the text goes', () => {
  const stored: WholeRequest = { arguments: { note: LONG } };

  it('clears it with the yes, and the token still runs the call', () => {
    const ticket = ask(stored);
    expect(rowOf(ticket.approvalId).fullDetail).toContain('made-up words');
    service.grant(ticket.approvalId);
    expect(rowOf(ticket.approvalId)).toMatchObject({ fullDetail: null, requestText: 'stored' });
    expect(service.consume(ticket.token, BINDING).outcome).toBe('granted');
  });

  it('keeps one request code before and after the answer', () => {
    const { approvalId } = ask(stored);
    const asked = approvalStepUpHash(rowOf(approvalId));
    service.deny(approvalId);
    expect(rowOf(approvalId).fullDetail).toBeNull();
    expect(approvalStepUpHash(rowOf(approvalId))).toBe(asked);
  });

  it('clears it with the no', () => {
    const { approvalId } = ask(stored);
    service.deny(approvalId);
    expect(rowOf(approvalId).fullDetail).toBeNull();
  });

  it('clears it once the card expires', () => {
    vi.useFakeTimers();
    try {
      const { approvalId } = ask(stored);
      vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000);
      expect(partsOf(approvalId)).toBeUndefined();
      service.sweepExpired();
      expect(rowOf(approvalId).fullDetail).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps none for a person’s own answer', () => {
    const route = { capabilityId: 'ui.approve_doc_route', inputHash: 'made-up-hash' };
    const ticket = service.recordOwnAnswer(
      { ...route, summary: 'Allow a route', wholeRequest: stored },
      'made-up-person'
    );
    expect(rowOf(ticket.approvalId)).toMatchObject({ fullDetail: null, requestText: 'stored' });
    expect(service.consume(ticket.token, route).outcome).toBe('granted');
  });
});
