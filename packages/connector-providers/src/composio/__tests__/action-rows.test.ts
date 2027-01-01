import { describe, expect, it } from 'vitest';
import { connectorActionRows } from '../action-rows.js';

const rows = (
  toolkit: string,
  operationSlug: string,
  classification: 'read' | 'write' | 'destructive'
) => connectorActionRows({ toolkit, operationSlug, classification });

describe('connectorActionRows', () => {
  it('puts an action its name settles on one row', () => {
    expect(rows('gmail', 'GMAIL_FETCH_EMAILS', 'read')).toEqual(['read']);
    expect(rows('gmail', 'GMAIL_SEND_EMAIL', 'write')).toEqual(['send']);
    expect(rows('slack', 'SLACK_SEND_MESSAGE', 'write')).toEqual(['send']);
    expect(rows('gmail', 'GMAIL_FORWARD_MESSAGE', 'destructive')).toEqual(['send']);
    expect(rows('gmail', 'GMAIL_DELETE_MESSAGE', 'destructive')).toEqual(['delete']);
    expect(rows('linear', 'LINEAR_ARCHIVE_ISSUE', 'destructive')).toEqual(['delete']);
  });

  it('holds a write it cannot place to the change row and the send row', () => {
    expect(rows('notion', 'NOTION_CREATE_PAGE', 'write')).toEqual(['change', 'send']);
    expect(rows('googlecalendar', 'GOOGLECALENDAR_CREATE_EVENT', 'write')).toEqual([
      'change',
      'send',
    ]);
  });

  it.each([
    ['gmail', 'GMAIL_PATCH_SEND_AS'],
    ['gmail', 'GMAIL_DELETE_FILTER'],
    ['gmail', 'GMAIL_SET_FORWARDING_ADDRESS'],
    ['github', 'GITHUB_MERGE_A_PULL_REQUEST'],
    ['github', 'GITHUB_DELETE_A_DEPLOY_KEY'],
    ['stripe', 'STRIPE_DELETE_CUSTOMER'],
    ['stripe', 'STRIPE_SEND_INVOICE'],
    ['github', 'GITHUB_REMOVE_STATUS_CHECK_CONTEXTS'],
    ['slack', 'SLACK_REMOVE_USER_FROM_CONVERSATION'],
    ['googlecalendar', 'GOOGLECALENDAR_REMOVE_ATTENDEE'],
    ['googlecalendar', 'GOOGLECALENDAR_ACL_DELETE'],
    ['notion', 'NOTION_UPDATE_PAGE'],
    ['notion', 'NOTION_UPDATE_SCHEMA_DATABASE'],
    ['googledocs', 'GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT'],
    ['madeup', 'MADEUP_SEND_MESSAGE'],
    ['madeup', 'MADEUP_SOMETHING_NEW'],
  ])('holds %s %s to the send row and the delete row', (toolkit, slug) => {
    expect(rows(toolkit, slug, 'destructive')).toEqual(['send', 'delete']);
  });

  it('holds an action that can do anything, or a name it cannot read, to every row', () => {
    const every = ['change', 'send', 'delete'];
    expect(rows('linear', 'LINEAR_RUN_QUERY_OR_MUTATION', 'write')).toEqual(every);
    expect(rows('linear', 'LINEAR_RUN_QUERY_OR_MUTATION', 'destructive')).toEqual(every);
    expect(rows('googlecalendar', 'GOOGLECALENDAR_BATCH_EVENTS', 'destructive')).toEqual(every);
    expect(rows('googledocs', 'GOOGLEDOCS_UPDATE_DOCUMENT_BATCH', 'destructive')).toEqual(every);
    expect(rows('gmail', 'GMAIL_DELETE\u0415_MESSAGE', 'destructive')).toEqual(every);
  });
});
