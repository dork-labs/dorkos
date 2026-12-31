import { describe, it, expect } from 'vitest';
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import type { RequestText } from '../model/use-request-text';
import { cardSentence } from '../lib/card-sentence';
import { buildApproval } from './ApprovalCard.fixtures';

const box: RequestText = {
  state: 'ready',
  fields: [
    { name: 'prompt', value: `Plan the week. ${'One page a day. '.repeat(20)}` },
    { name: 'tags', value: '[\n  "a",\n  "b"\n]' },
    { name: 'purge', value: 'true' },
    { name: 'count', value: '3' },
    { name: 'options', value: '{\n  "folder": "notes, tags: 9 items",\n  "deep": {}\n}' },
  ],
};
const card = (clause: string, overrides: Partial<PendingApproval> = {}) =>
  buildApproval({
    capabilityTitle: 'Start a chat',
    summary: `"Scout" wants to run "Start a chat"${clause}`,
    requestText: 'stored',
    ...overrides,
  });

describe('cardSentence', () => {
  it('drops what the request box says in full', () => {
    const clause =
      ' with prompt: "Plan the week. One page a day.…", tags: 2 items, purge: yes, count: 3, ' +
      'options.folder: "notes, tags: 9 items", options.deep: details, model: not set';
    expect(cardSentence(card(clause), box)).toBeUndefined();
    expect(cardSentence(card(''), box)).toBeUndefined();
  });

  it('drops a value whose long hex run only the box shows', () => {
    const value = `git show ${'f3a9c1d47b8e5026'.repeat(2)}`;
    const text: RequestText = { state: 'ready', fields: [{ name: 'command', value }] };
    const approval = card(' with command: "git show (hidden)"');
    expect(cardSentence(approval, text)).toBeUndefined();
    expect(cardSentence(approval, { state: 'loading' })).toBe(approval.summary);
  });

  it.each([
    ['an argument that is not there', 'risk: "Changes how it runs"'],
    ['a value said not to be there', 'purge: not set'],
    ['another value', 'prompt: "Plan the month.…"'],
    ['another count', 'tags: 3 items'],
    ['another answer', 'purge: no'],
  ])('keeps %s', (_what, pair) => {
    expect(cardSentence(card(` with count: 3, ${pair}`), box)).toBe(pair);
  });

  it.each(['loading', 'failed', 'none'] as const)(
    'keeps all of it while the text is %s',
    (state) => {
      const approval = card(' with count: 3');
      expect(cardSentence(approval, { state } as RequestText)).toBe(approval.summary);
    }
  );

  it.each([
    ['Delete the old notes. count: 3'],
    ['"Scout" wants to run "Another action" with count: 3'],
    ['"Scout" wants to run "Start a chat" with count: 3 and more'],
  ])('keeps a sentence in another form: %s', (summary) => {
    expect(cardSentence(card('', { summary }), box)).toBe(summary);
  });

  it('says a subject once, and keeps the rest beside it', () => {
    const subject = { kind: 'agent', label: 'Lab Scout', id: 'id-1' } as const;
    const named = { subject, otherArguments: 'count: 3, risk: "High"' };
    expect(cardSentence(card('', named), box)).toBe('risk: "High"');
    const remote = card(' with agent: "Lab Scout", count: 3', { subject, answerNeedsStepUp: true });
    expect(cardSentence(remote, box)).toBeUndefined();
  });

  it('knows an extension’s own sentence', () => {
    const source = { name: 'Mail' } as PendingApproval['source'];
    const summary = '"Scout" wants to run "Start a chat" from "Mail" with count: 3';
    expect(cardSentence(card('', { source, summary }), box)).toBeUndefined();
  });
});
