/**
 * The public record names the apps an app calls, as its approval card does.
 * Settings echoes the record's set with a yes, and the server checks that
 * echo against `declaredSet`, which counts the apps it calls: a record
 * without them made every Allow from Settings come back stale.
 */
import { describe, expect, it } from 'vitest';
import type { ExtensionManifest, ExtensionRecord } from '@dorkos/extension-api';
import { toPublic } from '../extension-manager-types.js';
import type { ExtensionApprovals } from '../extension-load-policy.js';

const record = (manifest: Partial<ExtensionManifest>, status = 'disabled') =>
  ({
    id: manifest.id,
    manifest: { name: manifest.id, version: '1.0.0', ...manifest },
    status,
    scope: 'global',
    origin: 'user',
    path: `/made-up/${manifest.id}`,
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
  }) as unknown as ExtensionRecord;

const NONE: ExtensionApprovals = { approvedToRun: [], approvedSources: {}, trustedSources: [] };

const board = record({ id: 'board', capabilities: { http: { apps: ['desk', 'gone'] } } });
const desk = record(
  {
    id: 'desk',
    name: 'Desk',
    exports: { http: [{ path: '/items', methods: ['GET'], callers: ['board'] }] },
  } as Partial<ExtensionManifest>,
  'active'
);

describe('the public record of an app that calls other apps', () => {
  // Purpose: Settings can echo what the server compares, by DorkOS's names.
  it('names each app it calls and what that app shares with it', () => {
    const records = new Map([['desk', desk]]);
    expect(toPublic(board, NONE, undefined, records).calledApps).toEqual([
      { id: 'desk', name: 'Desk', access: 'reads', opens: false },
      { id: 'gone', name: null, access: null, opens: false },
    ]);
  });

  it('carries no list for an app that calls none', () => {
    expect(toPublic(desk, NONE, undefined, new Map())).not.toHaveProperty('calledApps');
  });
});
