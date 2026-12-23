import { describe, expect, it } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import {
  connectionEventReceivers,
  whyNotReceiveConnectionEvent,
} from '../connection-event-receivers.js';

/** No person-made approvals: only a copy that ships with DorkOS may hold a grant. */
const NONE = { approvedToRun: [] };

/** A copy that ships with DorkOS, so it may hold a grant unless it is a dev link. */
function record(id: string, events: unknown, over: Partial<ExtensionRecord> = {}): ExtensionRecord {
  return {
    id,
    manifest: {
      id,
      name: `${id} app`,
      version: '1.0.0',
      serverCapabilities: { connections: [{ service: 'github', events }] },
    },
    status: 'active',
    scope: 'global',
    origin: 'core',
    path: `/extensions/${id}`,
    ...over,
  } as unknown as ExtensionRecord;
}

describe('connectionEventReceivers', () => {
  it('offers only a running mini app that declares the service and may hold a grant', () => {
    const records = [
      record('lookout', ['github_pull_request', 'github_pull_request']),
      record('silent', []),
      record('linked', ['github_pull_request'], { devLink: { path: '/dev/linked' } }),
      record('stopped', ['github_pull_request'], { status: 'disabled' }),
    ];
    expect(connectionEventReceivers(records, NONE, 'github')).toEqual([
      { id: 'lookout', name: 'lookout app', eventTypes: ['github_pull_request'] },
    ]);
    expect(connectionEventReceivers(records, NONE, 'gmail')).toEqual([]);
  });

  it('agrees with the subscribe check for each type it offers', () => {
    const records = [record('lookout', ['github_pull_request'])];
    expect(whyNotReceiveConnectionEvent(records, NONE, 'lookout', 'github', 'github_push')).toBe(
      'type_undeclared'
    );
    expect(
      whyNotReceiveConnectionEvent(records, NONE, 'lookout', 'github', 'github_pull_request')
    ).toBeNull();
  });
});
