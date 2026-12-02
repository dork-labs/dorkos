/**
 * An agent's widening change to a chat route, put on the owner's card
 * (DOR-4355 M4, kept by A1 ruling R6): the mount's card port for
 * `relay.widen_binding` (`CapabilityDoorPorts.agentCards`).
 *
 * Over HTTP an agent can't confirm it's the owner, so `relay.widen_binding`
 * is a person's door. An agent's change to a stored route that widens it is
 * not refused, as it was not on the hand route: the owner sees what it does,
 * from → to, read from the stored route, and says yes. The write then runs
 * once, as the agent, only while the route still matches what the card showed.
 *
 * A new route or a move from an agent gets no card, as before: the mount
 * answers it `person_only`.
 *
 * @module routes/relay-binding-agent-card
 */
import type { AdapterBinding, UpdateBindingRequest } from '@dorkos/shared/relay-schemas';
import { UpdateBindingRequestSchema } from '@dorkos/shared/relay-schemas';
import { chatModeWord } from '@dorkos/shared/permissions';
import { z } from 'zod';
import type { AgentCardPort } from './capability-agent-card.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { chatRouteFingerprint, updateWidens } from '../lib/relay/chat-route-widening.js';
import {
  raiseAgentCard,
  type AgentRaiseChange,
  type AgentRaiseEffect,
} from '../services/core/approvals/agent-raise/agent-raise-cards.js';
import type { AdapterManager } from '../services/relay/adapter-manager.js';
import {
  updateChatRoute,
  type ChatRouteWriteDeps,
} from '../services/relay/chat-routes/chat-route-writes.js';
import { CapabilityToolError } from '../services/core/capabilities/index.js';
import { cardConnection, type CardConnection } from './relay-adapter-http.js';
import { toolRefusalProblem } from './capability-refusals.js';

/** An id from the stored route, shown only when it is short and plain. */
function plainId(id: string | undefined): string | undefined {
  return id && /^[A-Za-z0-9_.:-]{1,64}$/.test(id) ? id : undefined;
}

/** Which chat the stored route answers, for the card. */
function routeChat(stored: AdapterBinding): string {
  if (!stored.chatId) return 'every chat';
  const id = plainId(stored.chatId);
  return id ? `chat ${id}` : 'one chat';
}

/** Which agent the stored route reaches, for the card. */
function routeAgent(stored: AdapterBinding): string {
  const id = plainId(stored.agentId);
  return id ? `agent ${id}` : 'its agent';
}

/** Yes or No, for a card. */
const yesNo = (value: boolean): string => (value ? 'Yes' : 'No');

/**
 * What a chat route change does, read against the stored route, for the
 * owner's card: each field it changes, from → to. Every word comes from the
 * stored route and the fields the change names.
 *
 * @param stored - The route as stored.
 * @param change - The change.
 * @param card - The connection as `cardConnection` names it.
 */
export function bindingUpdateEffect(
  stored: AdapterBinding,
  change: UpdateBindingRequest,
  card: CardConnection
): AgentRaiseEffect {
  const changes: AgentRaiseChange[] = [];
  const add = (what: string, from: string, to: string) => {
    if (from !== to) changes.push({ what, from, to });
  };
  // In the app's own level words ("Ask first → Act"), never the raw mode ids.
  if (change.permissionMode !== undefined)
    add(
      'Permission level',
      chatModeWord(stored.permissionMode),
      chatModeWord(change.permissionMode)
    );
  const flags = [
    ['canInitiate', 'May start chats'],
    ['canReply', 'May reply'],
    ['canReceive', 'May receive messages'],
    ['enabled', 'Turned on'],
  ] as const;
  for (const [key, what] of flags) {
    const next = change[key];
    if (next !== undefined) add(what, yesNo(stored[key]), yesNo(next));
  }
  if (change.bridge !== undefined) add('Shown in a room', stored.bridge ?? 'none', change.bridge);
  const filter = (value: string | null | undefined) => value ?? 'Every chat';
  if (change.chatId !== undefined) add('Which chat', filter(stored.chatId), filter(change.chatId));
  if (change.channelType !== undefined)
    add('Which kind of chat', filter(stored.channelType), filter(change.channelType));
  if (change.roomId !== undefined) add('Room', stored.roomId ?? 'none', change.roomId ?? 'none');
  return {
    summary: `Let the chat route that sends ${routeChat(stored)} to ${routeAgent(stored)} on ${card.headline} do more.`,
    changes,
    ...(card.note ? { notes: [card.note] } : {}),
  };
}

/** The widening door's input, as far as a card reads it: a stored route's id and its change. */
const CardInput = z.object({ ...UpdateBindingRequestSchema.shape, bindingId: z.string().min(1) });

/**
 * The card port for `relay.widen_binding`.
 *
 * @param manager - Where the stored route and its connection are read.
 * @param writes - The chat route writes, as the agent's yes runs them.
 * @returns The port.
 */
export function chatRouteAgentCard(
  manager: Pick<AdapterManager, 'getBindingStore' | 'getAdapter' | 'getManifest'>,
  writes: ChatRouteWriteDeps
): AgentCardPort {
  return (input, facts) => {
    if (!facts.agentIdentity && !presentsAgentIdentity(facts)) return undefined;
    // A new route or a move gets no card: a change to a stored route only, as before.
    const raw = typeof input === 'object' && input !== null ? input : {};
    // A change naming a new route's own fields is refused by the door itself, never carded.
    if (['agentId', 'adapterId', 'platformChatType'].some((key) => Object.hasOwn(raw, key))) {
      return undefined;
    }
    const parsed = CardInput.safeParse(raw);
    if (!parsed.success) return undefined;
    const { bindingId, ...change } = parsed.data;
    const stored = manager.getBindingStore()?.getById(bindingId);
    if (!stored || updateWidens(stored, change).length === 0) return undefined;
    const shown = chatRouteFingerprint(stored);
    return raiseAgentCard(
      { identity: facts.agentIdentity, presentsAgent: true },
      {
        kind: 'relay.binding',
        target: bindingId,
        input: change,
        effect: bindingUpdateEffect(stored, change, cardConnection(manager, stored.adapterId)),
        // The write lands only while the route still matches the card, checked inside it.
        run: async () => {
          const caller = facts.agentIdentity ? { identity: facts.agentIdentity } : {};
          try {
            const result = await updateChatRoute(writes, bindingId, change, caller, (current) => {
              return chatRouteFingerprint(current) === shown;
            });
            return { status: 200, body: result };
          } catch (err) {
            if (!(err instanceof CapabilityToolError)) throw err;
            const refused = toolRefusalProblem(err.payload);
            return { status: refused.status, body: refused };
          }
        },
      }
    );
  };
}
