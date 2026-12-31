import { describe, expect, it } from 'vitest';
import { appCallRows } from '../app-row.js';
import { writeReachesOutside } from '../../reaches-outside.js';

type Call = Parameters<typeof appCallRows>[0];

const rows = (
  toolkit: string,
  operationSlug: string,
  capabilityClassification: 'read' | 'write' | 'destructive',
  args: Record<string, unknown> = {},
  provider = 'composio'
) =>
  appCallRows(
    {
      operation: { toolkit, operationSlug, capabilityClassification },
      provider: { type: provider },
    } as unknown as Call,
    writeReachesOutside(operationSlug, args)
  ).rows;

describe('appCallRows', () => {
  it('puts a write that stays in the account on the change row', () => {
    expect(rows('gmail', 'GMAIL_CREATE_EMAIL_DRAFT', 'write')).toEqual(['change']);
    expect(rows('linear', 'LINEAR_CREATE_LINEAR_ISSUE', 'write')).toEqual(['change']);
  });

  it('follows the send row too once an event invites somebody', () => {
    const slug = 'GOOGLECALENDAR_CREATE_EVENT';
    expect(rows('googlecalendar', slug, 'write', { summary: 'Focus' })).toEqual(['change']);
    expect(rows('googlecalendar', slug, 'write', { attendees: ['ana@example.com'] })).toEqual([
      'change',
      'send',
    ]);
  });

  it('holds a write to an app nobody has reviewed to both rows', () => {
    expect(rows('notion', 'NOTION_CREATE_PAGE', 'write')).toEqual(['change', 'send']);
  });

  it('never settles a raw query on one row, in any app', () => {
    expect(rows('linear', 'LINEAR_RUN_QUERY_OR_MUTATION', 'write')).toHaveLength(3);
  });

  it('reads nothing into the name when the app names its own actions', () => {
    const every = ['change', 'send', 'delete'];
    expect(rows('gmail', 'GMAIL_SEND_EMAIL', 'write', {}, 'raw-mcp')).toEqual(every);
    expect(rows('gmail', 'GMAIL_SEND_EMAIL', 'write', {}, 'dorkos-managed')).toEqual(['send']);
  });
});
