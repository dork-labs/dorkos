/**
 * The host's gate on `ctx.wakes` for an isolated extension (spec
 * `one-wake-and-watchers` §7.4): whatever the child sends, a copy whose real
 * ctx has no `wakes` is refused at the host, and the real ctx is never reached.
 */
import { describe, expect, it } from 'vitest';
import type { DataProviderContext } from '@dorkos/extension-api/server';
import { setup } from '../../isolation/__tests__/ctx-dispatcher/fixtures.js';
import { wakeGateRefusal } from '../wake-gate.js';

describe('the wakes gate', () => {
  // Purpose: a child that sends wakes.* anyway is refused by the host with a code it can branch on.
  it('refuses every wakes member when the real ctx has no wakes', async () => {
    const t = setup();
    for (const [i, path] of [
      'wakes.register',
      'wakes.fire',
      'wakes.cancel',
      'wakes.list',
    ].entries()) {
      const ret = await t.call(path, [{}], i + 1);
      expect(ret.ok).toBe(false);
      expect(ret.error).toMatchObject({
        name: 'WakeError',
        code: 'not_allowed',
        message: "This app didn't ask to wake your chats.",
      });
    }
  });

  // Purpose: a copy the host gave wakes passes; other gates are not this one's.
  it('opens only for a ctx that has wakes, and only for its own gate', () => {
    const withWakes = { wakes: {} } as unknown as DataProviderContext;
    const without = {} as DataProviderContext;
    expect(wakeGateRefusal('wakes', withWakes)).toBeNull();
    expect(wakeGateRefusal('agents', without)).toBeNull();
    expect(wakeGateRefusal(undefined, without)).toBeNull();
    expect(wakeGateRefusal('wakes', without)).not.toBeNull();
  });
});
