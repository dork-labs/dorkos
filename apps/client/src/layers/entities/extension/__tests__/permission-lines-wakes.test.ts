/**
 * Waking chats on the card (spec `one-wake-and-watchers` §7.3): the card line,
 * the re-ask line, and the yes echoing both grants back so the server's check
 * against what the person was shown holds.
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

const WATCHER: ExtensionPermissionView = {
  runtime: 'subprocess',
  net: [],
  run: [],
  agents: false,
  hasPage: false,
  wakes: true,
  watchTools: ['watch_thing'],
};

const textOf = (
  view: ExtensionPermissionView,
  added?: Parameters<typeof extensionPermissionLines>[1]
) => extensionPermissionLines(view, added).map(permissionLineText);

describe('the card and wakes', () => {
  // Purpose: the card says it, and only for a copy that asks.
  it('shows the line for allow.wakes and not otherwise', () => {
    expect(textOf(WATCHER)).toContain('Can wake a chat that asks it to watch something.');
    expect(textOf({ ...WATCHER, wakes: false })).not.toContain(
      'Can wake a chat that asks it to watch something.'
    );
  });

  // Purpose: a re-ask leads with the new grant, from the server's additions or the app's own compare.
  it('says what is new on a re-ask', () => {
    const added = permissionsAddedSince(
      approvedSetOf({ ...WATCHER, wakes: false, watchTools: [] })!,
      approvedSetOf(WATCHER)!
    );
    expect(added).toMatchObject({ wakes: true, watchTools: ['watch_thing'] });
    expect(textOf(WATCHER, added)[0]).toBe('Now also wants to wake chats that ask it to watch.');
  });

  // Purpose: the yes echoes both, so a card that showed them is not refused as stale.
  it('echoes both grants with a yes, read from an installed copy', () => {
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
        id: 'pr-pal',
        name: 'PR Pal',
        version: '1.0.0',
        serverCapabilities: {
          runtime: 'subprocess',
          allow: { net: [], run: [], agents: false, wakes: true },
        },
        tools: [{ name: 'watch_thing', registersWatches: true }],
      },
    } as unknown as ExtensionRecordPublic;
    expect(approvedSetOf(permissionViewFromRecord(record))).toMatchObject({
      wakes: true,
      watchTools: ['watch_thing'],
    });
  });
});
