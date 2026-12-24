/**
 * A connected app's events on the card (spec `one-wake-and-watchers` §10.3):
 * each declared event type in plain words, the re-ask line for new ones, and
 * the yes echoing them so the server's check against the card holds.
 */
import { describe, expect, it } from 'vitest';
import type { ExtensionRecordPublic } from '@dorkos/extension-api';
import {
  approvedSetOf,
  extensionPermissionLines,
  permissionLineText,
  permissionsAddedSince,
  permissionViewFromRecord,
  type ExtensionPermissionView,
} from '../lib/permission-lines';

const REVIEW_BUDDY: ExtensionPermissionView = {
  runtime: 'subprocess',
  net: [],
  run: [],
  agents: false,
  hasPage: false,
  connectionEvents: {
    github: ['pull_request.opened', 'pull_request.review_submitted', 'issueComment:created'],
  },
};

const textOf = (
  view: ExtensionPermissionView,
  added?: Parameters<typeof extensionPermissionLines>[1]
) => extensionPermissionLines(view, added).map(permissionLineText);

describe('the card and connection events', () => {
  // Purpose: each slug reaches the person as plain words, under its service.
  it('lists each event type in plain words', () => {
    expect(textOf(REVIEW_BUDDY)).toContain(
      'Can receive these events from github: Pull request opened Pull request review submitted Issue comment created'
    );
  });

  // Purpose: a re-ask leads with the new type and never lists it twice.
  it('says which event types are new on a re-ask', () => {
    const seen = approvedSetOf({
      ...REVIEW_BUDDY,
      connectionEvents: { github: ['pull_request.opened', 'issueComment:created'] },
    })!;
    const added = permissionsAddedSince(seen, approvedSetOf(REVIEW_BUDDY)!);
    expect(added?.connectionEvents).toEqual({ github: ['pull_request.review_submitted'] });
    const lines = textOf(REVIEW_BUDDY, added);
    expect(lines).toContain(
      'Now also wants these events from github: Pull request review submitted'
    );
    expect(lines).toContain(
      'Can receive these events from github: Pull request opened Issue comment created'
    );
  });

  // Purpose: the yes echoes the events, so a card that showed them is not refused as stale.
  it('echoes the event types with a yes, read from an installed copy', () => {
    const record = {
      isolation: {
        runtime: 'subprocess',
        net: [],
        run: [],
        resolvedRun: [],
        agents: false,
        memoryMb: 256,
      },
      bundleReady: false,
      hasServerEntry: true,
      hasDataProxy: false,
      manifest: {
        id: 'review-buddy',
        name: 'Review Buddy',
        version: '1.0.0',
        serverCapabilities: {
          runtime: 'subprocess',
          allow: { net: [], run: [], agents: false },
          connections: [
            {
              service: 'github',
              access: 'read',
              operations: ['GITHUB_GET_A_PULL_REQUEST'],
              events: ['pull_request.opened', 'issue_comment.created'],
            },
          ],
        },
      },
    } as unknown as ExtensionRecordPublic;
    expect(approvedSetOf(permissionViewFromRecord(record))).toMatchObject({
      connectionEvents: { github: ['issue_comment.created', 'pull_request.opened'] },
    });
  });
});
