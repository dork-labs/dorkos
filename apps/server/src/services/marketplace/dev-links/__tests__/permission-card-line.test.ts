import { describe, expect, it } from 'vitest';
import type { ApprovedPermissionSet } from '@dorkos/shared/config-schema';
import { describePermissionSet, parsePermissionSet } from '../permission-card-line.js';

const SEPARATE: ApprovedPermissionSet = {
  runtime: 'subprocess',
  net: ['api.example.com'],
  run: ['git'],
  agents: true,
  slots: ['command-palette.items', 'pages'],
};

describe('describePermissionSet', () => {
  // Purpose: the card names places in DorkOS's words, never raw keys (DOR-4282).
  it('names places in plain words, in card order', () => {
    expect(describePermissionSet(SEPARATE, true)).toBe(
      'runs separately; connects to api.example.com; runs git; messages your agents; shows in a page, ⌘K commands'
    );
    expect(
      describePermissionSet(
        { runtime: 'in-process', net: [], run: [], agents: false, slots: ['dialog'] },
        false
      )
    ).toBe('only screens; shows in dialogs');
  });

  it('leaves out unknown keys and an empty list', () => {
    expect(
      describePermissionSet(
        { runtime: 'in-process', net: [], run: [], agents: false, slots: ['made-up'] },
        true
      )
    ).toBe('runs inside DorkOS with full access to this computer');
  });
});

describe('parsePermissionSet', () => {
  // Purpose: the line reads back to the keys it was written from.
  it('reads its own line back into keys', () => {
    const line = describePermissionSet(SEPARATE, true);
    expect(parsePermissionSet(line)).toEqual({
      ...SEPARATE,
      slots: ['pages', 'command-palette.items'],
    });
    expect(describePermissionSet(parsePermissionSet(line)!, true)).toBe(line);
  });

  it('reads a line with no places as no places', () => {
    expect(parsePermissionSet('only screens')?.slots).toEqual([]);
  });

  it('refuses words it does not write', () => {
    expect(parsePermissionSet('only screens; shows in pages')).toBeNull();
    expect(
      parsePermissionSet('runs separately; no internet; shows in a page, a portal')
    ).toBeNull();
  });
});

describe('the wake grants on a dev-link card', () => {
  // Purpose: a yes records wakes and watch tools, so the card a person reads names them
  // (one-wake §7.3), and the line reads back to the very set it was written from.
  it('names allow.wakes and the watch tools, and reads them back', () => {
    const set: ApprovedPermissionSet = {
      runtime: 'subprocess',
      net: [],
      run: [],
      agents: false,
      slots: [],
      wakes: true,
      watchTools: ['watch_alpha', 'watch_zeta'],
    };
    const line = describePermissionSet(set, true);
    expect(line).toBe(
      'runs separately; no internet; wakes chats that ask it to watch; watch tools watch_alpha, watch_zeta'
    );
    expect(parsePermissionSet(line)).toEqual(set);
    expect(line).not.toBe(
      describePermissionSet({ ...set, wakes: undefined, watchTools: undefined }, true)
    );
  });
});

describe('the connection events on a dev-link card', () => {
  // Purpose: a yes records each service's events (one-wake §10.3), so the card names
  // them and the line reads back to the same set; without that, the retry was refused.
  it.each([
    { runtime: 'subprocess' as const, starts: 'runs separately; no internet; ' },
    { runtime: 'in-process' as const, starts: 'only screens; ' },
  ])('names the events of a $runtime app and reads them back', ({ runtime, starts }) => {
    const set: ApprovedPermissionSet = {
      runtime,
      net: [],
      run: [],
      agents: false,
      slots: ['pages'],
      connectionEvents: { linear: ['issue.created'], github: ['push', 'pull_request.opened'] },
    };
    const line = describePermissionSet(set, false);
    expect(line).toBe(
      `${starts}events from github: pull_request.opened, push; events from linear: issue.created; shows in a page`
    );
    expect(parsePermissionSet(line)).toEqual({
      ...set,
      connectionEvents: { github: ['pull_request.opened', 'push'], linear: ['issue.created'] },
    });
  });
});
