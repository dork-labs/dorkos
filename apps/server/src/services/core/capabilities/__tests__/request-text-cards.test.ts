/**
 * The capability gate's cards, from the ask to the retry its yes lets through: the whole request
 * is on the card or kept beside it, whichever way the card is written.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalServiceAction } from '@dorkos/shared/approval-schemas';
import { APPROVAL_FULL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { describeServiceAction } from '../../../connectors/execution/approval-card/service-action.js';
import { namedSubject } from '../../approvals/approval-subject.js';
import { readFullDetail } from '../../approvals/approval-storable.js';
import { ApprovalService } from '../../approvals/index.js';
import { describePatchDetail, wholePatchDetail } from '../../operator/config-patch-card.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type GatedAction,
  type TierEnforcementRequest,
} from '../tier-enforcement.js';

const LONG = 'made-up words '.repeat(30);
const ACTION: GatedAction = {
  id: 'probe.move',
  title: 'Move a note',
  tier: 'destructive',
  area: null,
  approvalDisplayFields: ['note', 'count'],
};

let db: ReturnType<typeof createTestDb>;
let approvals: ApprovalService;
beforeEach(() => {
  db = createTestDb();
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
});
afterEach(() => resetCapabilityTierGate());

type Call = Pick<TierEnforcementRequest, 'input'> & Partial<TierEnforcementRequest>;

/** Raise a call's card, and read back where its text is and what it holds. */
function ask(call: Call) {
  const request = { action: ACTION, ...call } as TierEnforcementRequest;
  const asked = enforceCapabilityTier(request);
  if (asked.outcome !== 'approval_required') throw new Error(`expected a card: ${asked.outcome}`);
  const card = approvals.getPending(asked.payload.approvalId)!;
  const read = readFullDetail(db, card.approvalId, true);
  const parts = read?.kind === 'fields' ? read.fields : [];
  /** Allow the card, then retry the same call with its token. */
  const allowAndRetry = () => {
    const refused = approvals.grant(card.approvalId);
    if (refused) return refused;
    return enforceCapabilityTier({ ...request, approvalToken: asked.payload.approvalToken })
      .outcome;
  };
  return { card, parts: Object.fromEntries(parts.map((p) => [p.name, p.value])), allowAndRetry };
}

describe('a card the gate raises', () => {
  it('says its request is on it when the sentence lists every argument whole', () => {
    const { card, parts, allowAndRetry } = ask({ input: { note: 'plan', count: 2 } });
    expect(card.requestText).toBe('on-card');
    expect(parts).toEqual({});
    expect(allowAndRetry()).toBe('allowed');
  });

  it('shows the request text on an action card', () => {
    const { card, parts, allowAndRetry } = ask({
      input: { note: 'plan', count: 2, dest: 'garden', confirmationToken: 'made-up' },
    });
    expect(card.requestText).toBe('stored');
    expect(parts).toEqual({
      note: 'plan',
      count: '2',
      dest: 'garden',
      confirmationToken: '(hidden)',
    });
    expect(allowAndRetry()).toBe('allowed');
  });

  it('can only be declined when its request is over the limit', () => {
    const { card, allowAndRetry } = ask({
      input: { note: 'x '.repeat(APPROVAL_FULL_DETAIL_MAX_LENGTH) },
    });
    expect(card).toMatchObject({ requestText: 'too-long', cannotAllow: true });
    expect(allowAndRetry()).toBe('incomplete');
  });

  it('keeps the whole text of a detail its action shortened', () => {
    const { card, parts, allowAndRetry } = ask({
      action: { ...ACTION, approvalViewDetail: () => ({ text: 'start…', whole: LONG }) },
      input: { note: 'plan', count: 2 },
    });
    expect(card).toMatchObject({ detail: 'start…', requestText: 'stored' });
    expect(parts['Full details']).toBe(LONG);
    expect(allowAndRetry()).toBe('allowed');
  });

  it('keeps a value from its action’s own view that the sentence shortens', () => {
    const { card, parts } = ask({
      action: { ...ACTION, approvalView: (input) => ({ ...(input as object), count: LONG }) },
      input: { note: 'plan' },
    });
    expect(card.requestText).toBe('stored');
    expect(parts).toEqual({ note: 'plan', 'count (on the card)': LONG });
  });

  it('keeps texts the call’s change shortens', () => {
    const { parts } = ask({
      action: { ...ACTION, approvalBesides: [{ name: 'Full task prompt', value: LONG }] },
      input: { note: 'plan' },
      change: 'Prompt: made-up words…',
    });
    expect(parts['Full task prompt']).toBe(LONG);
  });

  it('keeps the whole of a name and a folder the card shortens', () => {
    const label = 'Wren of the long garden '.repeat(5);
    const subject = namedSubject('agent', {
      label,
      id: 'agent-wren',
      place: '/made-up/garden/wren',
    });
    const { card, parts } = ask({
      action: { ...ACTION, approvalSubject: { field: 'note', kind: 'agent' } },
      input: { note: 'agent-wren' },
      subject,
    });
    expect(card.requestText).toBe('stored');
    expect(card.subject).not.toHaveProperty('wholeNames');
    expect(parts).toMatchObject({
      'Full agent name': label,
      'Full folder': '/made-up/garden/wren',
    });
  });

  it('keeps a connected app’s whole arguments under its own rules, and names it shortens', () => {
    const connectionLabel = 'garden-post '.repeat(20).trim();
    const sent = { subject: 'plan \u202Egnp', body: LONG, cookie: 'made-up' };
    const serviceAction: ApprovalServiceAction = describeServiceAction({
      toolkit: 'gmail',
      connectionLabel,
      identityHint: null,
      operationSlug: 'GMAIL_DELETE_MESSAGE',
      inputSchema: {},
      arguments: sent,
    });
    const { card, parts, allowAndRetry } = ask({
      input: { connectionId: 'conn-1', operationRevisionId: 'rev-1', arguments: sent },
      serviceAction,
    });
    expect(card.requestText).toBe('stored');
    expect(card.serviceAction).toMatchObject({ actionName: 'Delete message' });
    expect(card.serviceAction).not.toHaveProperty('wholeNames');
    expect(parts).toMatchObject({
      connectionId: 'conn-1',
      subject: sent.subject,
      body: LONG,
      cookie: '(hidden)',
      'Full account name': connectionLabel,
    });
    expect(allowAndRetry()).toBe('allowed');
  });
});

it('a settings change writes every value whole beside the shortened list', () => {
  const patch = { ui: { theme: LONG } };
  const stored = { ui: { theme: 'plain' } };
  expect(describePatchDetail(patch, stored)).toContain('…');
  expect(wholePatchDetail(patch, stored)).toContain(`→ ${JSON.stringify(LONG)}`);
});
