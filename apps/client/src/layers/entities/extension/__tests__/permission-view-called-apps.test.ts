/**
 * Settings → Extensions echoes the set its row showed with a yes. For an app
 * that calls another app, that set must name the apps it calls, as the
 * server reads them: without them the server finds the app asking for more
 * than the person saw and refuses every Allow as stale, so the person loops.
 */
import { describe, expect, it } from 'vitest';
import type { ExtensionRecordPublic } from '@dorkos/extension-api';
import { approvedSetOf, permissionViewFromRecord } from '../lib/permission-lines';

/** A made-up app that reads one other app and opens another's pages. */
function caller(calledApps?: ExtensionRecordPublic['calledApps']): ExtensionRecordPublic {
  return {
    isolation: {
      runtime: 'subprocess',
      net: ['api.example.com:443'],
      run: [],
      resolvedRun: [],
      agents: false,
      memoryMb: 256,
    },
    bundleReady: false,
    hasServerEntry: true,
    hasDataProxy: false,
    manifest: {
      id: 'board',
      name: 'Board',
      version: '1.0.0',
      capabilities: { http: { apps: ['desk', 'notes'] } },
    },
    ...(calledApps ? { calledApps } : {}),
  } as unknown as ExtensionRecordPublic;
}

describe('the yes from an installed app that calls other apps', () => {
  // Purpose: the echo carries what the server compares, so Allow lands.
  it('echoes the apps it calls, what each shares and which it opens', () => {
    const set = approvedSetOf(
      permissionViewFromRecord(
        caller([
          { id: 'desk', name: 'Desk', access: 'reads' },
          { id: 'notes', name: 'Notes', access: null, opens: true },
        ])
      )
    );
    expect(set).toMatchObject({
      apps: ['desk', 'notes'],
      appAccess: { desk: 'reads' },
      appOpens: ['notes'],
    });
  });

  // Purpose: a server that sends no list adds nothing, rather than guessing.
  it('adds no apps when the server named none', () => {
    expect(approvedSetOf(permissionViewFromRecord(caller()))).not.toHaveProperty('apps');
  });
});
