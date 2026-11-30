/**
 * Identity's cases (spec `space-computer-contract` §15.1 H6 and H7, step W2):
 * each end reads what the other is from its own record, never from what the
 * other sends, and proves itself only with the key the other end pinned.
 *
 * @module test-utils/wire-cases/identity
 */
import { expect } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import type { WireCase, WireStart } from '../wire-conformance.js';

const LIST: RelayCall = {
  op: 'tools.list',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YM9J',
  sessionId: '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c',
};

/** Both ends speak `tools.list`, so only identity stands between a call and its answer. */
const SPEAKS: WireStart = {
  computer: [...SESSION_RELAY_FEATURES, 'tools.list'],
  home: ['tools.list'],
};

/** Why the handshake's cases run over the wire alone. */
const HANDSHAKE_ONLY = 'the handshake and its keys exist only on the channel';

/** H6 (the frame) and H7. */
export const IDENTITY_CASES: readonly WireCase[] = [
  {
    name: 'H6: a call from a computer the home’s record calls a computer closes the connection, unserved',
    async run(runner) {
      // In process this proves only that the server opens no agent-computer
      // link for such a record (a link would serve the call and stay up); the
      // close itself is the harness's stand-in. Over the wire, the real
      // connection decodes the call with the chat schema and closes.
      const ends = await runner.startUnchecked({ ...SPEAKS, homeRole: 'computer' });
      // No `features` frame: the home names nothing it would ask a computer.
      expect(ends.received().map((frame) => frame.type)).not.toContain('features');
      const outcome = await ends.send(LIST);
      expect(outcome.ok).toBe(false);
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.served).toEqual([]);
    },
  },
  {
    name: 'H6: a home whose record says computer agrees to nothing, so the computer sends no call',
    async run(runner) {
      const ends = await runner.start({ ...SPEAKS, homeRole: 'computer' });
      expect(ends.home.agreed()).toEqual([]);
      expect(ends.computer.agreed()).toEqual([]);
      const before = ends.computer.sent();
      const outcome = ends.computer.call(LIST);
      await ends.settle();
      await expect(outcome).resolves.toMatchObject({ ok: false, error: { code: 'needs_update' } });
      expect(ends.computer.sent()).toBe(before);
      expect(ends.home.connected() && ends.computer.connected()).toBe(true);
    },
  },
  {
    name: 'a computer whose pin says computer closes on a features frame: no home makes it an agent computer',
    async run(runner) {
      const ends = await runner.start({ ...SPEAKS, pinRole: 'computer' });
      await ends.settle();
      expect(ends.computer.connected()).toBe(false);
      expect(ends.computer.agreed()).toEqual([]);
      expect(ends.home.served).toEqual([]);
    },
  },
  {
    name: 'H7: a home that signs with a key the computer did not pin fails the handshake, and nothing is served',
    channelOnly: HANDSHAKE_ONLY,
    async run(runner) {
      const ends = await runner.start({ ...SPEAKS, forged: 'home' });
      await ends.settle();
      expect(ends.computer.connected()).toBe(false);
      expect(ends.home.connected()).toBe(false);
      expect(ends.computer.agreed()).toEqual([]);
      const outcome = ends.computer.call(LIST);
      await ends.settle();
      await expect(outcome).resolves.toMatchObject({ ok: false });
      expect(ends.home.served).toEqual([]);
    },
  },
  {
    name: 'H7: a computer that signs with a key its home did not pin fails the handshake, and nothing is served',
    channelOnly: HANDSHAKE_ONLY,
    async run(runner) {
      const ends = await runner.start({ ...SPEAKS, forged: 'computer' });
      await ends.settle();
      expect(ends.home.connected()).toBe(false);
      expect(ends.home.agreed()).toEqual([]);
      expect(ends.computer.connected()).toBe(false);
      const outcome = ends.computer.call(LIST);
      await ends.settle();
      await expect(outcome).resolves.toMatchObject({ ok: false });
      expect(ends.home.served).toEqual([]);
    },
  },
];
