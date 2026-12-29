import { describe, it, expect } from 'vitest';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';

import { waitsBehindReclaimGrace, warmPoolOptions } from '../warm-pool-options.js';

describe('waitsBehindReclaimGrace (DOR-4498)', () => {
  // Purpose: work known to be an agent's, or somebody DorkOS can't place, waits
  // behind a busy lane's grace.
  it.each([
    ['another agent', { turnStarter: 'agent' }],
    ['a chat_send from an agent', { turnStarter: 'agent-message' }],
    ['a burst of room posts', { turnStarter: 'room-messages' }],
    ['a stranger', { turnStarter: 'outside-message' }],
    ['a webhook', { turnStarter: 'webhook' }],
    ['a starter DorkOS could not place', { turnStarter: 'unknown' }],
    ['a stranger on Telegram', { turnStarter: 'telegram', carriedMarks: { outsider: true } }],
    ['an agent post in a room', { roomTurn: { turnStarter: 'agent' } }],
    ['a scheduled task', { contextPlace: 'task' }],
    ['a heartbeat', { contextPlace: 'heartbeat' }],
  ] as const)('waits for %s', (_label, opts) => {
    expect(waitsBehindReclaimGrace(opts as MessageOpts)).toBe(true);
  });

  // Purpose: a person, or a turn nothing marks as an agent's, never waits. The
  // app's own message route sets no starter, and a direct Telegram or Slack
  // turn carries only `unattendedApprovals`, so both land here.
  it.each([
    ['a person in the app', { turnStarter: 'person' }],
    ['a person on Telegram', { turnStarter: 'telegram' }],
    ['a person on Slack', { turnStarter: 'slack' }],
    ['the owner in a room', { roomTurn: { turnStarter: 'person' } }],
    ['the app message route (no starter)', {}],
    ['a chat binding turn', { unattendedApprovals: true }],
    ['no options at all', undefined],
  ] as const)('does not wait for %s', (_label, opts) => {
    expect(waitsBehindReclaimGrace(opts as MessageOpts | undefined)).toBe(false);
  });
});

describe('warmPoolOptions', () => {
  // Purpose: the closures read the turn that is opening NOW, not the one the
  // session was first warmed for.
  it('reads the opening turn at call time', () => {
    const bundle: { slotWait?: { notify: () => void; personTurn: boolean } } = {};
    const options = warmPoolOptions(bundle);
    let told = 0;

    bundle.slotWait = { notify: () => (told += 1), personTurn: false };
    expect(options.skipReclaimGrace()).toBe(false);
    bundle.slotWait = { notify: () => (told += 1), personTurn: true };
    expect(options.skipReclaimGrace()).toBe(true);
    options.onWaitingForSlot();
    expect(told).toBe(1);
  });

  // Purpose: the one production launch with no turn opening is
  // `PersistentDispatch.stage()` warming a cold chat for a person's staged
  // message. A person never waits behind the grace, so neither does it.
  it('a staged warm-up skips the grace', () => {
    expect(warmPoolOptions({}).skipReclaimGrace()).toBe(true);
  });
});
