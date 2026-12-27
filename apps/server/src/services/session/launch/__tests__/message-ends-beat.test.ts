/**
 * Any message but a beat's own, sent into the chat a beat runs in, ends that beat (spec `heartbeats`
 * §7.2): the send tells the space side through the turn port, before anything else can refuse it.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnOrigin } from '../../origin/turn-origin.js';
import { isBeatTurn, registerBeatTurn, resetBeatTurns } from '../../../heartbeats/beat-turns.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';
import { dispatchSessionMessage } from '../launch-session.js';

const CHAT = '22222222-2222-4222-8222-222222222222';

beforeEach(() => runtimeRegistry.setDb(createTestDb()));
afterEach(() => resetBeatTurns());

/** Send into the beat's chat, on a runtime nobody registered, so no turn starts. */
async function send(origin: TurnOrigin): Promise<boolean> {
  registerBeatTurn(CHAT, { agentId: 'agent-tide', beatId: 'b1', messageId: 'm1' });
  const sent = dispatchSessionMessage({
    sessionId: CHAT,
    request: { content: 'hi', runtime: 'nobody-registered' },
    clientId: 'c',
    meshCore: undefined,
    roomSessionPlace: undefined,
    origin,
  });
  await expect(sent).rejects.toThrow('not registered');
  return isBeatTurn(CHAT);
}

it('ends the beat for a person’s message, and keeps it for the beat’s own', async () => {
  expect(await send({ kind: 'interactive' })).toBe(false);
  expect(await send({ kind: 'heartbeat' })).toBe(true);
});
