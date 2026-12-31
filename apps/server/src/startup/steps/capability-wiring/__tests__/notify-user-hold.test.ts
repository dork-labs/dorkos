/**
 * A marked turn's `relay_notify_user` asks first unless it lands with the owner alone (spec
 * `fewer-asks` §8.2.1), at every level, and no switch lifts it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdapterBinding } from '@dorkos/shared/relay-schemas';
import type { AgentToolDeps } from '../../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { markedHoldByInput } from '../../../../services/core/capabilities/pre-gate-refusals.js';
import { markedTurnAsksInArea } from '../../../../services/core/capabilities/marked-turn-holds.js';
import { setTrustedSourcesPort } from '../../../../services/core/turn-power/mark-record/trusted-sources.js';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../services/runtimes/claude-code/runtime-constants.js';
import { recordTurnLevels } from '../../../../services/core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../../services/core/turn-power/live-outsider-turns.js';
import { composeCapabilityRegistryForDocs } from '../../../../services/core/self-description/dorkos-registry.js';
import { gateViewOf } from '../../../../services/core/capabilities/declarations/gate-action.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../../../services/core/capabilities/permission-enforcement.js';
import { registerNotifyUserHold } from '../notify-user-hold.js';
import { subjectOfCall } from '../../../../services/core/approvals/approval-subject.js';
import { approvalBindingInput } from '../../../../services/core/capabilities/declarations/gate-action.js';
import { hashApprovalInput } from '../../../../services/core/approvals/index.js';
import {
  checkedNotifyTargetLabel,
  setNotifyTurnMarks,
} from '../../../../services/relay/notify-target.js';
import { createRelayNotifyUserHandler } from '../../../../services/relay/agent-tools/relay-message-tools.js';
import { deliverOverRelay } from '../../../../services/notifications/channels/relay.js';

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
    sessionId: 'chat-juno',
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
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => [],
      ownerMadeAt: () => true,
      outsideTextOff: () => true,
    });
    expect(hold({ kind: 'group', approver: true })).toBe('messages');
  });

  it('asks at Full too, as a connected-app send that reaches outsiders does', () => {
    hold({ kind: 'group', approver: true });
    const call = { input: { message: 'x' }, identity: { agentPath: AGENT } };
    const atFull = { strangerTurn: false, outwardAtFull: true };
    expect(markedTurnAsksInArea('relay_notify_user', call, atFull)).toBe(true);
    const clean = { strangerTurn: false, outwardAtFull: false };
    expect(markedTurnAsksInArea('relay_notify_user', call, clean)).toBe(false);
  });

  it('asks in a marked turn in a chat set to Full, through the real gate', async () => {
    resetLiveOutsiderTurns();
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    try {
      const action = composeCapabilityRegistryForDocs()
        .capabilities.map((capability) => gateViewOf(capability))
        .find((view) => (view.id as string) === 'relay_notify_user')!;
      const decide = async (chat: Parameters<typeof deps>[0], sessionId: string) => {
        registerNotifyUserHold(() => deps(chat));
        const identity = { agentPath: AGENT, displayName: 'Juno', createdAt: 'x' };
        const input = { message: 'Invoices are late.' };
        return resolveCallPermission({ action, identity, sessionId, input });
      };
      const atFull = 'chat-juno-full';
      await fullTurn(atFull, true);
      expect(await decide({ kind: 'group', approver: true }, atFull)).toMatchObject({
        state: 'ask',
      });
      // The owner's own chat takes it unasked, and a clean turn at Full is not held.
      expect(await decide({ kind: 'private', approver: true }, atFull)).not.toMatchObject({
        state: 'ask',
      });
      const clean = 'chat-juno-clean';
      await fullTurn(clean, false);
      expect(await decide({ kind: 'group', approver: true }, clean)).not.toMatchObject({
        state: 'ask',
      });
    } finally {
      resetPermissionGate();
      resetLiveOutsiderTurns();
    }
  });
});

/** Run one turn in a chat set to Full, carrying outside words when `marked`. */
async function fullTurn(sessionId: string, marked: boolean): Promise<void> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  const opts = marked ? { permissionCeiling: CARRIED_OUTSIDER_LEVEL } : undefined;
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

describe("the chat a marked turn's note was checked against", () => {
  const chats = {
    owner: binding('00000000-0000-4000-8000-00000000000a', 'private', '555'),
    group: binding('00000000-0000-4000-8000-00000000000b', 'group', '-900'),
    other: binding('00000000-0000-4000-8000-00000000000c', 'group', '-901'),
  };
  type Chat = keyof typeof chats;
  /** Juno's three chats; `latest` is the one most recently active. */
  function all(latest: Chat) {
    return {
      bindingStore: { getAll: () => Object.values(chats) },
      bindingRouter: {
        getSessionsByBinding: (id: string) =>
          (Object.keys(chats) as Chat[])
            .filter((name) => chats[name].id === id)
            .map((name) => ({
              scope: 'chat' as const,
              chatId: (chats[name] as unknown as { chatId: string }).chatId,
              sessionId: `s-${name}`,
              lastActivityAt: name === latest ? 2 : 1,
            })),
      },
      adapterManager: {
        listAdapters: () => [
          { config: { id: 'tg-1', type: 'telegram', config: { approverAllowlist: '555' } } },
        ],
      },
    };
  }
  const note = { message: 'Invoices are late.' };
  /** The tool's own send, from Juno's chat, with `latest` the most recent chat by then. */
  const send = async (
    latest: Chat,
    publish: Publish,
    chat: string | null = 'chat-juno',
    handlerFor = createRelayNotifyUserHandler
  ) => {
    const toolDeps = {
      ...all(latest),
      relayCore: { publish },
      meshCore: { get: () => undefined },
      relayReach: {
        deliverOverRelay: (input: never, reach: object) =>
          deliverOverRelay(input, { ...reach, isRelayEnabled: () => true } as never),
        noteBeatBypass: () => {},
        notifyAgentNote: () => {},
      },
    } as unknown as AgentToolDeps;
    const identity = {
      subject: 'relay.agent.juno',
      agentId: 'agent-juno',
      sessionId: () => chat ?? undefined,
    };
    const answer = await handlerFor(toolDeps, identity)(note);
    return JSON.parse(answer.content[0]!.text) as { sent: boolean; code?: string };
  };
  /** The gate's check of Juno's note, as the call (or its retry with a yes) runs it. */
  const check = (latest: Chat) => {
    registerNotifyUserHold(
      () =>
        ({ ...all(latest), meshCore: deps({ kind: 'private', approver: true }).meshCore }) as never
    );
    return markedHoldByInput('relay_notify_user', {
      input: note,
      sessionId: 'chat-juno',
      identity: { agentPath: AGENT },
    });
  };

  it("sends only to the owner's chat it was checked against, though a group spoke since", async () => {
    expect(check('owner')).toBeUndefined();
    const publish = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('group', publish)).toMatchObject({ sent: false, code: 'NOT_OWNER_ALONE' });
    expect(publish).not.toHaveBeenCalled();
  });

  it('sends a note a person said yes to only to the chat the card named', async () => {
    expect(check('group')).toBe('messages');
    expect(checkedNotifyTargetLabel(note, 'chat-juno')).toBe('a telegram chat');
    // Another chat sending the same words never sees this chat on its card.
    expect(checkedNotifyTargetLabel(note, 'chat-kai')).toBeUndefined();
    const publish = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('owner', publish)).toMatchObject({ sent: false, code: 'TARGET_CHANGED' });
    expect(publish).not.toHaveBeenCalled();
    check('group');
    const unchanged = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('group', unchanged)).toMatchObject({ sent: true });
    expect(unchanged).toHaveBeenCalledTimes(1);
  });

  it('binds a yes to the chat its card named: a retry that finds another is a new approval', async () => {
    const notify = composeCapabilityRegistryForDocs().get('relay.notify_user')!;
    /** One call (its own parsed input), checked with `latest` the most recent chat. */
    const boundFor = async (latest: Chat) => {
      const call = { message: note.message };
      registerNotifyUserHold(
        () =>
          ({
            ...all(latest),
            meshCore: deps({ kind: 'private', approver: true }).meshCore,
          }) as never
      );
      markedHoldByInput('relay_notify_user', {
        input: call,
        sessionId: 'chat-juno',
        identity: { agentPath: AGENT },
      });
      const { binding } = await subjectOfCall(notify, all(latest) as never, call, {} as never);
      return hashApprovalInput(approvalBindingInput(gateViewOf(notify), call, undefined, binding));
    };
    // The card's call and its retry, both against the group: one approval fits both.
    expect(await boundFor('group')).toBe(await boundFor('group'));
    // The retry finds another chat by then: the card's yes does not fit it.
    expect(await boundFor('other')).not.toBe(await boundFor('group'));
  });

  it('refuses a yes whose retry finds another group by then', async () => {
    expect(check('group')).toBe('messages');
    // The retry with the token runs the check again, and another group is the latest now.
    expect(check('other')).toBe('messages');
    const publish = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('other', publish)).toMatchObject({ sent: false, code: 'TARGET_CHANGED' });
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses a marked call whose check is gone, as when two identical calls share one', async () => {
    check('owner');
    check('owner');
    const refused = vi.fn();
    setNotifyTurnMarks({ marked: () => true, refused });
    const first = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('owner', first)).toMatchObject({ sent: true });
    const second = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    expect(await send('group', second)).toMatchObject({ sent: false, code: 'TARGET_CHANGED' });
    expect(second).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledWith('chat-juno');
    // A clean turn has no check to keep, and sends as before.
    setNotifyTurnMarks({ marked: () => false, refused });
    expect(await send('group', second)).toMatchObject({ sent: true });
    // A call with no chat has no mark to read: unknown is never clean.
    expect(await send('group', second, null)).toMatchObject({ code: 'TARGET_CHANGED' });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('hands the words on as marked only when the turn is marked', async () => {
    const delivered = vi.fn(async (_input: { expectTarget?: unknown; marked?: boolean }) => ({
      ok: false as const,
      reason: 'NO_BINDING' as const,
      availableChannels: [],
    }));
    const sendChecked = async (marked: boolean) => {
      expect(check('group')).toBe('messages');
      setNotifyTurnMarks({ marked: () => marked, refused: () => {} });
      const toolDeps = {
        ...all('group'),
        relayCore: { publish: vi.fn() },
        meshCore: { get: () => undefined },
        relayReach: {
          deliverOverRelay: delivered,
          noteBeatBypass: () => {},
          notifyAgentNote: () => {},
        },
      } as unknown as AgentToolDeps;
      const identity = {
        subject: 'relay.agent.juno',
        agentId: 'agent-juno',
        sessionId: () => 'chat-juno',
      };
      await createRelayNotifyUserHandler(toolDeps, identity)(note);
      return delivered.mock.lastCall![0];
    };
    const expectTarget = { bindingId: chats.group.id, chatId: '-900' };
    expect(await sendChecked(true)).toMatchObject({ expectTarget, marked: true });
    expect(await sendChecked(false)).toMatchObject({ expectTarget, marked: false });
  });

  it('refuses every send when nothing wired how to read a chat’s mark', async () => {
    vi.resetModules();
    const fresh = await import('../../../../services/relay/agent-tools/relay-message-tools.js');
    const publish = vi.fn<Publish>(async () => ({ deliveredTo: 1 }));
    const answer = await send('owner', publish, 'chat-juno', fresh.createRelayNotifyUserHandler);
    expect(answer).toMatchObject({ sent: false, code: 'TARGET_CHANGED' });
    expect(publish).not.toHaveBeenCalled();
  });
});

/** The relay's publish, as a test stands in for it. */
type Publish = (
  subject: string,
  payload: unknown,
  options: unknown
) => Promise<{ deliveredTo: number }>;

/** A Telegram binding of Juno's. */
function binding(id: string, kind: 'private' | 'group', chatId: string): AdapterBinding {
  return {
    id,
    adapterId: 'tg-1',
    agentId: 'agent-juno',
    platformChatType: kind,
    canInitiate: true,
    enabled: true,
    chatId,
  } as unknown as AdapterBinding;
}
