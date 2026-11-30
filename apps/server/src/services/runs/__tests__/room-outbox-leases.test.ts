/**
 * The room outboxes' graceful let-go (DOR-5217): a stopping boot hands back only the waiting rows
 * it holds itself. Another live boot's rows and a claimed row's `once` effect stay as they are.
 */
import { expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { EffectStore } from '../effects/effect-store.js';

const STOPPING = '01BOOTSTOPPINGAAAAAAAAAAAA';
const OTHER = '01BOOTOTHERBBBBBBBBBBBBBBB';

it('releaseHeldOf hands back only this boot’s repeatable effects of the kind', () => {
  let now = 1_000;
  const effects = new EffectStore(createTestDb(), { now: () => now });
  const held = (key: string, owner: string, delivery: 'repeatable' | 'once') =>
    effects.insertHeld(
      { kind: 'deliver_room_handoff', key, payload: {}, delivery, notAfter: 60_000 },
      owner,
      60_000
    );
  held('handoff:mine', STOPPING, 'repeatable');
  held('handoff:theirs', OTHER, 'repeatable');
  held('handoff:claimed', STOPPING, 'once');
  effects.insertHeld(
    {
      kind: 'report_to_parent',
      key: 'report:mine',
      payload: {},
      delivery: 'repeatable',
      notAfter: 60_000,
    },
    STOPPING,
    60_000
  );
  now = 2_000;

  effects.releaseHeldOf('deliver_room_handoff', STOPPING);

  expect(effects.byKey('handoff:mine')).toMatchObject({ state: 'pending', availableAt: 2_000 });
  expect(effects.byKey('handoff:theirs')).toMatchObject({ state: 'leased', leaseOwner: OTHER });
  expect(effects.byKey('handoff:claimed')).toMatchObject({ state: 'leased', leaseOwner: STOPPING });
  expect(effects.byKey('report:mine')).toMatchObject({ state: 'leased', leaseOwner: STOPPING });
});
