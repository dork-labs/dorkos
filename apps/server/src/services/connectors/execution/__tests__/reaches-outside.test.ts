/**
 * Which connected-app writes reach people outside the team (DOR-3683). A turn that read an
 * outsider's words asks a person before one, even at Full autonomy; a draft or a label does not.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { preflightResultOf, writeReachesOutside } from '../reaches-outside.js';

describe('writeReachesOutside', () => {
  it('a send, a reply and a forward reach people outside', () => {
    for (const slug of ['GMAIL_SEND_EMAIL', 'GMAIL_REPLY_TO_THREAD', 'GMAIL_FORWARD_MESSAGE']) {
      expect(writeReachesOutside(slug, { recipient_email: 'a@example.com' }), slug).toBe(true);
    }
  });

  it('a draft, a label and restoring trash stay in the account', () => {
    for (const slug of [
      'GMAIL_CREATE_EMAIL_DRAFT',
      'GMAIL_UPDATE_DRAFT',
      'GMAIL_ADD_LABEL_TO_EMAIL',
      'GMAIL_UNTRASH_MESSAGE',
      'GOOGLECALENDAR_CREATE_CALENDAR',
    ]) {
      expect(writeReachesOutside(slug, { recipient_email: 'a@example.com' }), slug).toBe(false);
    }
  });

  it.each(['GMAIL_MOVE_TO_TRASH', 'GMAIL_MOVE_THREAD_TO_TRASH'])(
    'does not exempt %s from the outward default',
    (slug) => {
      expect(writeReachesOutside(slug, {})).toBe(true);
    }
  );

  it('a new event reaches people only when it names someone', () => {
    expect(writeReachesOutside('GOOGLECALENDAR_CREATE_EVENT', { summary: 'Focus' })).toBe(false);
    expect(writeReachesOutside('GOOGLECALENDAR_CREATE_EVENT', { attendees: [] })).toBe(false);
    expect(
      writeReachesOutside('GOOGLECALENDAR_CREATE_EVENT', { attendees: ['a@example.com'] })
    ).toBe(true);
    expect(writeReachesOutside('GOOGLECALENDAR_EVENTS_IMPORT', { guests: 'a@example.com' })).toBe(
      true
    );
  });

  it('an email address anywhere in a new event counts, under any field name', () => {
    for (const args of [
      { people: ['a@example.com'] },
      { extra: { emails: [{ value: 'Ann <a@example.com>' }] } },
      { description: 'with a@example.com', send_updates: 'none' },
    ]) {
      expect(writeReachesOutside('GOOGLECALENDAR_CREATE_EVENT', args), JSON.stringify(args)).toBe(
        true
      );
    }
  });

  it('a changed event always reaches people: no argument the agent writes can say otherwise', () => {
    for (const slug of [
      'GOOGLECALENDAR_UPDATE_EVENT',
      'GOOGLECALENDAR_PATCH_EVENT',
      'GOOGLECALENDAR_QUICK_ADD',
    ]) {
      expect(writeReachesOutside(slug, { summary: 'Moved' }), slug).toBe(true);
      // Google then emails nobody, but the guests still see the change on their calendars.
      expect(writeReachesOutside(slug, { summary: 'Moved', send_updates: 'none' }), slug).toBe(
        true
      );
      expect(writeReachesOutside(slug, { sendUpdates: 'none', attendees: [] }), slug).toBe(true);
    }
  });

  it('a write it has never seen counts as reaching outside', () => {
    expect(writeReachesOutside('GMAIL_SOMETHING_NEW', {})).toBe(true);
    expect(writeReachesOutside('SLACK_SEND_MESSAGE', {})).toBe(true);
  });
});

describe('preflightResultOf', () => {
  /** The preflight for one call of `slug` in `classification`. */
  const preflightFor = (
    capabilityClassification: 'read' | 'write' | 'destructive',
    operationSlug: string
  ) =>
    preflightResultOf({
      authorityBinding: { approvalScope: { digest: 'd' } },
      serviceAction: { actionName: 'Act', serviceName: 'Gmail' },
      operation: { capabilityClassification, operationSlug, toolkit: 'gmail' },
      provider: { type: 'composio' },
      arguments: {},
    } as never);

  it('a read reaches nobody, a destructive action cannot be undone, a write is by what it does', () => {
    expect(preflightFor('read', 'GMAIL_LIST_MESSAGES').outward).toBe(false);
    expect(preflightFor('destructive', 'GMAIL_DELETE_LABEL').outward).toBe(true);
    expect(preflightFor('write', 'GMAIL_SEND_EMAIL').outward).toBe(true);
    expect(preflightFor('write', 'GMAIL_CREATE_EMAIL_DRAFT').outward).toBe(false);
  });

  it('carries the authority and the card unchanged', () => {
    expect(preflightFor('write', 'GMAIL_SEND_EMAIL')).toMatchObject({
      authorityBinding: { approvalScope: { digest: 'd' } },
      approvalServiceAction: { actionName: 'Act', serviceName: 'Gmail' },
    });
  });
});
