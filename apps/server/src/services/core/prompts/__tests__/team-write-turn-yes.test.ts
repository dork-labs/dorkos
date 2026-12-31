/**
 * How long a person's one yes for a turn lasts, driven through the real level seam: until the turn
 * ends or any message is delivered into it.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { recordTurnLevels } from '../../turn-power/turn-levels.js';
import { resetChainOrigins } from '../../turn-power/turn-start-marks.js';
import { connectorWriteCard } from '../connector-write-gate.js';
import {
  noteHandedOn,
  noteWholeTurnCard,
  resetTurnYeses,
  settleHandedOn,
  takeWholeTurnYes,
  turnYesStands,
  wasHandedOn,
} from '../team-write-turn-yes.js';

const TRACKER = 'connection-tracker';

const runtime = recordTurnLevels(
  {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    deliverIntoTurn: async () => ({ status: 'delivered' }),
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', data: {} } as StreamEvent;
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime,
  () => 'acceptEdits'
);

let counter = 0;

/** A chat with a turn running, stopped after its first event. */
async function runningTurn(chat = `turn-yes-${(counter += 1)}`) {
  const events = runtime.sendMessage(chat, 'hi');
  await events.next();
  return { chat, events };
}

/** A person says yes to a card raised in the chat's turn, and the approved write runs. */
function sayYes(chat: string, between: () => void = () => {}) {
  noteWholeTurnCard('approval-1', { chat, connectionId: TRACKER });
  between();
  takeWholeTurnYes('approval-1', chat, TRACKER);
}

/** A message joins the chat's running turn. */
function deliver(chat: string, mode: 'steer' | 'stage') {
  void runtime.deliverIntoTurn!(chat, 'one more thing', { mode } as never);
}

afterEach(() => {
  resetTurnYeses();
  resetChainOrigins();
});

describe('a yes that covers the rest of a turn', () => {
  it('covers that connection alone, until the turn ends', async () => {
    const { chat, events } = await runningTurn();
    sayYes(chat);
    expect(turnYesStands(chat, TRACKER)).toBe(true);
    expect(turnYesStands(chat, 'connection-other')).toBe(false);
    for await (const _event of events) {
      // drain
    }
    expect(turnYesStands(chat, TRACKER)).toBe(false);
    await runningTurn(chat);
    expect(turnYesStands(chat, TRACKER)).toBe(false);
  });

  it('lapses when the turn is stopped early', async () => {
    const { chat, events } = await runningTurn();
    sayYes(chat);
    await events.return(undefined);
    expect(turnYesStands(chat, TRACKER)).toBe(false);
  });

  it.each(['steer', 'stage'] as const)('lapses when a message is delivered: %s', async (mode) => {
    const { chat } = await runningTurn();
    sayYes(chat);
    deliver(chat, mode);
    expect(turnYesStands(chat, TRACKER)).toBe(false);
  });

  it('never starts when a message arrived while the card waited', async () => {
    const { chat } = await runningTurn();
    sayYes(chat, () => deliver(chat, 'steer'));
    expect(turnYesStands(chat, TRACKER)).toBe(false);
  });

  it('covers nothing for a card that never said it would', async () => {
    const { chat } = await runningTurn();
    noteWholeTurnCard('approval-1', undefined);
    takeWholeTurnYes('approval-1', chat, TRACKER);
    expect(turnYesStands(chat, TRACKER)).toBe(false);
  });
});

describe('a call a runtime’s own gate handed on', () => {
  it('waits for DorkOS’s gate until it runs itself, whatever else runs first', async () => {
    const { chat } = await runningTurn();
    expect(wasHandedOn(chat)).toBe(false);
    noteHandedOn('digest-1', chat);
    settleHandedOn('digest-other', chat);
    expect(wasHandedOn(chat)).toBe(true);
    settleHandedOn('digest-1', chat);
    expect(wasHandedOn(chat)).toBe(false);
  });

  it('counts two calls that are the same as two', async () => {
    const { chat } = await runningTurn();
    noteHandedOn('digest-1', chat);
    noteHandedOn('digest-1', chat);
    settleHandedOn('digest-1', chat);
    expect(wasHandedOn(chat)).toBe(true);
    settleHandedOn('digest-1', chat);
    expect(wasHandedOn(chat)).toBe(false);
  });

  it('asks in every turn, so its card never says the mark alone raised it', async () => {
    const { chat } = await runningTurn();
    const call = {
      action: { id: 'connectors.execute_write' },
      sessionId: chat,
      teamWrite: {
        toolkit: 'linear',
        slug: 'LINEAR_UPDATE_ISSUE',
        classification: 'write' as const,
        argumentNames: ['issueId', 'title'],
        // Turned off since the runtime's gate let it by.
        confirmed: false,
        synced: false,
        connectionId: TRACKER,
        agentId: 'agent-wren',
        sessionId: chat,
        digest: 'digest-1',
      },
    };
    expect(connectorWriteCard(call, true, 'switch')).toMatchObject({ markAlone: 'switch' });
    expect(connectorWriteCard(call, false)).toBeUndefined();
    noteHandedOn('digest-1', chat);
    expect(connectorWriteCard(call, false)).toBeDefined();
    const marked = connectorWriteCard(call, true, 'switch');
    expect(marked).toMatchObject({ forOutsideWords: true });
    expect(marked).not.toHaveProperty('markAlone');
  });
});
