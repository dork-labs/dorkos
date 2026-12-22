/**
 * A marked turn's `relay_notify_user` asks first unless it lands with the owner alone (spec
 * `fewer-asks` §8.2.1), at every level, and no switch lifts it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AdapterBinding } from '@dorkos/shared/relay-schemas';
import type { AgentToolDeps } from '../../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { markedHoldByInput } from '../../../../services/core/capabilities/pre-gate-refusals.js';
import { heldInMarkedTurn } from '../../../../services/core/capabilities/marked-turn-holds.js';
import { setTrustedSourcesPort } from '../../../../services/core/turn-power/mark-record/trusted-sources.js';
import { registerNotifyUserHold } from '../notify-user-hold.js';

const AGENT = '/agents/juno';

/** Juno's one Telegram chat: its kind, whether it is bridged into a room, whose it is. */
function deps(chat: { kind: 'private' | 'group'; bridged?: boolean; approver: boolean }) {
  const binding = {
    id: '00000000-0000-4000-8000-000000000001',
    adapterId: 'tg-1',
    agentId: 'agent-juno',
    platformChatType: chat.kind,
    canInitiate: true,
    enabled: true,
    chatId: '555',
    ...(chat.bridged ? { bridge: 'room', roomId: 'r-1' } : {}),
  } as unknown as AdapterBinding;
  return {
    meshCore: { getSubjectByPath: () => ({ subject: 'relay.agent.juno', agentId: 'agent-juno' }) },
    bindingStore: { getAll: () => [binding] },
    bindingRouter: {
      getSessionsByBinding: () =>
        chat.bridged
          ? []
          : [{ scope: 'chat' as const, chatId: '555', sessionId: 's-1', lastActivityAt: 1 }],
    },
    bridgeStore: {
      listLiveBridges: () =>
        chat.bridged
          ? [
              {
                bindingId: binding.id,
                roomId: 'r-1',
                adapterId: 'tg-1',
                chatId: '555',
                lastActivityAt: '2026-10-13T03:00:00Z',
              },
            ]
          : [],
    },
    adapterManager: {
      listAdapters: () => [
        {
          config: {
            id: 'tg-1',
            type: 'telegram',
            config: { approverAllowlist: chat.approver ? '555' : '' },
          },
        },
      ],
    },
  } as unknown as AgentToolDeps;
}

/** The area the hold asks under for Juno's note, or undefined when it passes. */
function hold(chat: Parameters<typeof deps>[0]) {
  registerNotifyUserHold(() => deps(chat));
  return markedHoldByInput('relay_notify_user', {
    input: { message: 'Invoices are late.' },
    identity: { agentPath: AGENT },
  });
}

afterEach(() => setTrustedSourcesPort(undefined));

describe("a marked turn's note to a person", () => {
  it('holds a bridged group, and a chat with anyone but the owner', () => {
    expect(hold({ kind: 'group', bridged: true, approver: true })).toBe('messages');
    expect(hold({ kind: 'group', approver: true })).toBe('messages');
    expect(hold({ kind: 'private', approver: false })).toBe('messages');
  });

  it("passes the owner's own one-to-one chat", () => {
    expect(hold({ kind: 'private', approver: true })).toBeUndefined();
  });

  it('is still held with the "Outside text" switch Off', () => {
    setTrustedSourcesPort({ list: () => [], ownerMadeAt: () => true, outsideTextOff: () => true });
    expect(hold({ kind: 'group', approver: true })).toBe('messages');
  });

  it('asks at Full too, as a connected-app send that reaches outsiders does', () => {
    hold({ kind: 'group', approver: true });
    const call = { input: { message: 'x' }, identity: { agentPath: AGENT } };
    expect(heldInMarkedTurn('relay_notify_user', { marked: true, strangerTurn: false }, call)).toBe(
      true
    );
    expect(
      heldInMarkedTurn('relay_notify_user', { marked: false, strangerTurn: false }, call)
    ).toBe(false);
  });
});
