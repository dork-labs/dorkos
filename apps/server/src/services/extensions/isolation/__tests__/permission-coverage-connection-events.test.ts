/**
 * A connected app's event types as a grant (spec `one-wake-and-watchers`
 * §10.3): an approval covers exactly the event types it saw, so an approved
 * copy that declares a new one stops and waits for a person, with a saved set
 * and with an approval from before the saved set existed. A copy that declares
 * none records nothing new.
 */
import { describe, expect, it } from 'vitest';
import type { ExtensionManifest, ExtensionRecord } from '@dorkos/extension-api';
import { ApprovedPermissionSetSchema } from '@dorkos/shared/config-schema';
import {
  addedSince,
  declaredSet,
  isSamePermissionSet,
  type ApprovedPermissionSet,
} from '../permission-coverage.js';
import { isWithinApprovedPermissions } from '../../extension-load-policy.js';

const PATH = '/home/.dork/extensions/pr-pal';
const DIGEST = `sha256:${'f'.repeat(64)}`;

/** A copy that runs separately and reads GitHub, receiving these event types. */
function record(events?: string[]): ExtensionRecord {
  return {
    id: 'pr-pal',
    manifest: {
      id: 'pr-pal',
      name: 'PR Pal',
      version: '1.0.0',
      serverCapabilities: {
        serverEntry: './server.ts',
        runtime: 'subprocess',
        allow: { net: [] },
        connections: [
          {
            service: 'github',
            access: 'read',
            operations: ['GITHUB_GET_A_PULL_REQUEST'],
            ...(events ? { events } : {}),
          },
        ],
      },
    } as unknown as ExtensionManifest,
    status: 'enabled',
    scope: 'global',
    origin: 'user',
    path: PATH,
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
    currentDigest: DIGEST,
  };
}

const PLAIN: ApprovedPermissionSet = {
  runtime: 'subprocess',
  net: [],
  run: [],
  agents: false,
  slots: [],
};

/** The approval fields of `config.extensions`, for this copy, with this saved set. */
function approvals(saved: ApprovedPermissionSet | undefined) {
  return {
    approvedToRun: ['pr-pal'],
    approvedSources: { 'pr-pal': { path: PATH, digest: DIGEST } },
    ...(saved ? { approvedPermissions: { 'pr-pal': saved } } : {}),
  };
}

describe('declaredSet and connection events', () => {
  // Purpose: a copy with no events keeps exactly the set it had, so no stored yes moves.
  it('adds nothing for a copy that declares no events', () => {
    expect(declaredSet(record().manifest)).toEqual(PLAIN);
  });

  // Purpose: the event types are recorded by service, sorted, and survive the config schema.
  it('records the event types by service, sorted', () => {
    const set = declaredSet(record(['push', 'pull_request.opened']).manifest);
    expect(set.connectionEvents).toEqual({ github: ['pull_request.opened', 'push'] });
    expect(ApprovedPermissionSetSchema.parse(set).connectionEvents).toEqual(set.connectionEvents);
  });
});

describe('an approved copy that adds an event type waits for a person', () => {
  const saved: ApprovedPermissionSet = { ...PLAIN, connectionEvents: { github: ['push'] } };

  // Purpose: the approval covers exactly the event types it saw.
  it('runs with the same event types, and stops on a new one', () => {
    expect(isWithinApprovedPermissions(record(['push']), approvals(saved))).toBe(true);
    const wider = record(['push', 'pull_request.opened']);
    expect(isWithinApprovedPermissions(wider, approvals(saved))).toBe(false);
    expect(addedSince(declaredSet(wider.manifest), saved)?.connectionEvents).toEqual({
      github: ['pull_request.opened'],
    });
  });

  // Purpose: dropping an event type is narrowing, which never asks.
  it('runs when an event type is dropped', () => {
    expect(isWithinApprovedPermissions(record(), approvals(saved))).toBe(true);
  });

  // Purpose: neither an approval from before the saved set nor an in-process set covers events.
  it('stops a copy whose approval predates the saved set, or is in-process', () => {
    expect(isWithinApprovedPermissions(record(['push']), approvals(undefined))).toBe(false);
    const inProcess: ApprovedPermissionSet = {
      runtime: 'in-process',
      net: [],
      run: [],
      agents: false,
    };
    expect(isWithinApprovedPermissions(record(['push']), approvals(inProcess))).toBe(false);
  });

  // Purpose: a saved set with other event types is a different set, so the yes is written again.
  it('treats a different event map as a different set', () => {
    const declared = declaredSet(record(['push']).manifest);
    expect(isSamePermissionSet(declared, saved)).toBe(true);
    expect(isSamePermissionSet(declared, PLAIN)).toBe(false);
  });
});
