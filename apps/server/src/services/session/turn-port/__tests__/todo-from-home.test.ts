/**
 * Which starts an agent computer takes as its home's to-do (spec
 * `space-computer-contract` §9; step W20): the home's own chat messages never
 * have that shape, and a computer that keeps its own to-dos refuses it.
 */
import { expect, it } from 'vitest';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { wireOriginOf, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { chatTurnInput } from '../../../conversations/chat-messages/sending/chat-turn-hand-over.js';
import { carriedStartOf } from '../../../runs/recovery/continue-after-restart.js';
import type { TurnRun } from '../../../runs/run-store.js';
import type { DispatchSessionMessageOpts } from '../../launch/launch-session.js';
import { createComputerTurnPort } from '../computer-turn-port.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const FROM = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const CHAT = '1c5b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const origin = { kind: 'chat-message' } as const;
const named = { runId: RUN, attempt: 1, wireOrigin: wireOriginOf(origin) };

/** A to-do as the home sends it, in a chat of its own. */
const TODO: TurnStartRequest = {
  ...named,
  sessionId: CHAT,
  agentId: AGENT,
  origin,
  tier: 'owner',
  content: 'Water the ferns',
  unattended: true,
  permissionCeiling: 'runtime-default',
};

/** Another chat's message as the home sends it. */
function message(fromSessionId: string): TurnStartRequest {
  // Where its words wait is the home's own, and never sent.
  const { sourceRef: _sourceRef, ...start } = chatTurnInput({
    fromSessionId,
    row: { id: 'receipt-1', queueMessageId: RUN },
    sessionId: CHAT,
    agent: { id: AGENT, path: '/agents/juno' },
    content: 'How are the ferns?',
  });
  return { ...named, ...start };
}

/** A computer, and what it launched. */
function computer(homeSavesTodos?: boolean) {
  const launched: DispatchSessionMessageOpts[] = [];
  const port = createComputerTurnPort({
    meshCore: () => ({ getProjectPath: () => '/agents/juno', listWithPaths: () => [] }),
    roomSessionPlace: () => undefined,
    ...(homeSavesTodos === undefined ? {} : { homeSavesTodos }),
    dispatch: async (opts) => {
      launched.push(opts);
      return {
        accepted: true,
        queued: false,
        queuePosition: 0,
        outcome: { messageId: RUN, requested: 'queue', applied: 'queue' },
      };
    },
  });
  return { launched, start: (request: TurnStartRequest) => port.start(request) };
}

it.each([undefined, false])(
  'is refused by a computer that keeps its own to-dos (%s)',
  async (on) => {
    const own = computer(on);
    await expect(own.start(TODO)).rejects.toThrow('A chat message names the chat that sent it');
    expect(own.launched).toEqual([]);

    const agents = computer(true);
    await agents.start(TODO);
    expect(agents.launched).toHaveLength(1);
  }
);

it('begins marked when the to-do was made from outside words', async () => {
  const agents = computer(true);
  await agents.start({ ...TODO, carriedMarks: { outsider: true } });
  await agents.start(TODO);
  expect(agents.launched.map((opts) => opts.carriedMarks)).toEqual([{ outsider: true }, undefined]);
});

it('is never what another chat’s message looks like', async () => {
  const agents = computer(true);
  const sent = message(FROM);
  expect(sent.askedByRef).toBe(`dork:chat:${FROM}`);
  await agents.start(sent);
  expect(agents.launched[0]?.clientId).toBe(chatClientId(FROM));

  // A sending chat that can't be named sends nothing, and a message that lost its sender is refused.
  expect(() => message('')).toThrow('DorkOS could not tell which chat sent this.');
  const { askedByRef: _sender, ...unnamed } = sent;
  await expect(agents.start(unnamed)).rejects.toThrow('A chat message names the chat that sent it');

  // Nor is one a restart cut, whose start was never saved: only a to-do says nobody attends it.
  const cut = { id: RUN, attempt: 1, origin } as TurnRun;
  const carried = carriedStartOf(cut, { byKey: () => undefined } as never);
  const continued = { ...unnamed, ...carried, permissionCeiling: 'runtime-default' } as const;
  await expect(agents.start(continued as TurnStartRequest)).rejects.toThrow(
    'A chat message names the chat that sent it'
  );
  expect(agents.launched).toHaveLength(1);
});
