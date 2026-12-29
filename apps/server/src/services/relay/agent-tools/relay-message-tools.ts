/**
 * The two relay messaging tools' handlers and words: `relay_list_endpoints`
 * and the `relay_notify_user` handler, as plain functions the capabilities in
 * `./relay-message-capabilities.ts` run (spec `computer-side-starts-alone`
 * §5.1, C9b). They left Claude Code's folder: the beat count, the delivery and
 * the inbox note come through `AgentToolDeps.relayReach`, and with nothing
 * wired `relay_notify_user` refuses.
 *
 * Agent-to-agent messaging no longer rides Relay: the send, inbox and
 * endpoint-registration tools were retired for the chat tools (spec
 * `spin-off-chats` §7, ADR 261009-171114).
 *
 * Every other Relay tool speaks to the message bus; this one reaches a person —
 * on an external chat channel when one is connected, and in DorkOS's own direct
 * messages when none is.
 *
 * **The delivery itself now rides the notification pipeline** (DOR-1383). The
 * verb is the `agent.note` notification kind, so a note also lands in the
 * operator's inbox as history rather than only passing through a chat window.
 * Nothing about the tool's surface, its scope or its bounds changed: the same
 * arguments, the same JSON answers, the same binding resolution, the same
 * `canInitiate` consent gate.
 *
 * **An external integration is still first preference**, unchanged: if a bound
 * Telegram or Slack chat resolves, the message goes there under exactly the
 * rules it always did. The DM is what happens instead of nothing (DOR-1209).
 *
 * **No count bounds it** (ADR 261006-225605, DOR-2739). The hourly note
 * allowance an agent once had was a cap on our own agent, not a guard against a
 * stranger, and it is gone: a note goes only inside a scope the OPERATOR
 * configured — their own DorkOS DM, or a binding they switched "Agent can start
 * conversations" on for (`canInitiate`) — and every note is recorded in the
 * inbox. Etiquette (`meta/agent-etiquette.md`) is held by review, not refusal.
 *
 * @module services/relay/agent-tools/relay-message-tools
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import type { RelayDeliveryOutcome } from '../../notifications/channels/relay.js';
import { noteNotifyRefused, notifyTurnMarked, takeCheckedNotifyTarget } from '../notify-target.js';
import { checkedCallTarget } from './notify-call-target.js';

/** Sender identity on a surface with no session (the external `/mcp` server). */
const EXTERNAL_MCP_SENDER = 'relay.external.mcp';

/** Server-resolved identity of the principal behind a Relay tool call. */
export interface SenderIdentity {
  /**
   * Relay subject used as the publish `from`. Namespace deny/allow rules match on the agent
   * subject `relay.agent.{ns}.{id}`, so this is the value access control keys on.
   */
  subject: string;
  /** Mesh agent id, only when the caller is a registered agent: selects its own bindings. */
  agentId?: string;
  /** The calling chat, when the tool runs in one: counts a note sent from a running beat. */
  sessionId?: () => string | undefined;
  /** The calling agent's home, from its verified identity: the mark is read with it. */
  agentPath?: string;
}

/**
 * The trusted sender identity for a Relay publish, server-side, never from tool arguments:
 * the verified agent's canonical subject (`meshCore.getSubjectByPath`, the un-stripped
 * registry entry its access rules were written under); any other caller gets a deterministic
 * non-agent subject, the session's folder leaf plus a short hash of the full path (DOR-514),
 * or the external sender with no folder at all.
 *
 * @param deps - Tool dependencies, for the registry lookup.
 * @param agentPath - The verified agent's home, when the call carries one.
 * @param cwd - The session's working directory, when known.
 */
export function senderIdentityOf(
  deps: AgentToolDeps,
  agentPath: string | undefined,
  cwd: string | undefined
): SenderIdentity {
  if (agentPath && deps.meshCore) {
    const identity = deps.meshCore.getSubjectByPath(agentPath);
    if (identity) return identity;
  }
  if (!cwd) return { subject: EXTERNAL_MCP_SENDER };
  const hash = createHash('sha256').update(cwd, 'utf8').digest('hex').slice(0, 8);
  return { subject: `relay.session.${path.basename(cwd)}-${hash}` };
}

/** The logical type of a Relay endpoint, from its subject prefix (as RelayCore names them). */
function inferEndpointType(
  subject: string
): 'dispatch' | 'query' | 'persistent' | 'agent' | 'unknown' {
  if (subject.startsWith('relay.inbox.dispatch.')) return 'dispatch';
  if (subject.startsWith('relay.inbox.query.')) return 'query';
  if (subject.startsWith('relay.inbox.')) return 'persistent';
  if (subject.startsWith('relay.agent.')) return 'agent';
  return 'unknown';
}

/** Guard that returns an error response when Relay is disabled. */
function requireRelay(deps: AgentToolDeps) {
  if (!deps.relayCore) {
    return jsonContent({ error: 'Message delivery is off', code: 'RELAY_DISABLED' }, true);
  }
  return null;
}

/** List all registered Relay endpoints. */
export function createRelayListEndpointsHandler(deps: AgentToolDeps) {
  return async () => {
    const err = requireRelay(deps);
    if (err) return err;
    const relay = deps.relayCore!;
    const endpoints = relay.listEndpoints();
    const dispatchTtlMs = relay.getDispatchInboxTtlMs();
    const typed = endpoints.map((ep) => {
      const type = inferEndpointType(ep.subject);
      const expiresAt =
        type === 'dispatch'
          ? new Date(new Date(ep.registeredAt).getTime() + dispatchTtlMs).toISOString()
          : null;
      // `owner` is deliberately dropped. Agents need it for nothing, and naming
      // every mailbox's owner in one unrestricted call is the reconnaissance
      // step for impersonating one. The app's HTTP route still returns it.
      const { owner: _owner, ...rest } = ep;
      return { ...rest, type, expiresAt };
    });
    return jsonContent({ endpoints: typed, count: typed.length });
  };
}

/** `relay_list_endpoints`' description, which the model reads. */
export const LIST_ENDPOINTS_DESCRIPTION =
  'List all registered message endpoints. Each endpoint includes subject, maildirPath, ' +
  "registeredAt, type ('dispatch'|'query'|'persistent'|'agent'|'unknown'), and expiresAt " +
  '(ISO timestamp for dispatch endpoints indicating 30-min TTL expiry; null for others).';

/** `relay_notify_user`'s description, which the model reads. */
export const NOTIFY_USER_DESCRIPTION =
  'Send a message to the user on a bound external channel (Telegram, Slack, etc.). ' +
  'Automatically resolves the best active chat. If channel is omitted, sends to the ' +
  'most recently active chat across all bound adapters, and — when no external chat ' +
  'is connected at all — to your direct message with the user inside DorkOS. The ' +
  'reply says which one it used as "surface": "integration" or "dorkos-dm". Specify ' +
  'channel to target a specific adapter type (e.g., "telegram") or adapter ID (e.g., ' +
  '"telegram-lifeos"); naming one means that channel or nothing, never the DorkOS ' +
  'direct message. This always INITIATES a message — replying to an inbound chat ' +
  'message happens automatically and does not need this tool. Fails with code ' +
  'INITIATE_NOT_ALLOWED when the resolved binding has "Agent can start conversations" ' +
  'turned off. Send one when something actually needs the person — anything you could say in the conversation you are ' +
  'already in belongs there instead. The chat you are bound to may be a GROUP or a ' +
  'conversation with someone other than your operator: write the message to be read by ' +
  'whoever is in that chat, never as a private aside.';

/** `relay_notify_user`'s input. */
export const NOTIFY_USER_INPUT = {
  message: z.string().describe('Message text to send to the user'),
  channel: z
    .string()
    .optional()
    .describe(
      'Optional adapter type or ID to target (e.g., "telegram", "telegram-lifeos"). Omit for most recent.'
    ),
};

/**
 * Turn the channel's outcome into the answer this tool has always given.
 *
 * The wording is deliberately preserved verbatim, refusal codes included: an
 * agent reading `NO_ACTIVE_SESSIONS` and being told to have the person message
 * the bot first is the difference between a retry that can work and one that
 * cannot.
 *
 * @param outcome - What the relay channel did, or `undefined` when it was never
 *   reached (the pipeline had nothing wired to send with).
 * @param channel - The channel the caller named, which changes two messages: a
 *   caller that named one never had a DM tried, so an error must not claim one
 *   failed and send them looking for a room nobody opened.
 */
function answerFor(outcome: RelayDeliveryOutcome | undefined, channel: string | undefined) {
  if (!outcome) {
    return jsonContent({ error: 'Binding system not available', code: 'BINDINGS_DISABLED' }, true);
  }
  if (outcome.ok) {
    if (outcome.surface === 'dorkos-dm') {
      return jsonContent({
        sent: true,
        surface: 'dorkos-dm',
        roomId: outcome.roomId,
        entryId: outcome.entryId,
        // The person reads it in your Direct chat with them (rule S12): the
        // chat id `chat_read` takes, and the session the app opens.
        ...(outcome.directChatId && { directChatId: outcome.directChatId }),
      });
    }
    return jsonContent({
      sent: true,
      // Where it actually landed. Said on both paths rather than only on the
      // fallback, because the caller's next sentence often depends on it —
      // "I've sent you the details on Telegram" is wrong when the details went
      // to a DorkOS DM, and neither is inferable from the other fields.
      surface: 'integration',
      subject: outcome.subject,
      adapterId: outcome.adapterId,
      adapterType: outcome.adapterType,
      chatId: outcome.chatId,
      ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
      deliveredTo: outcome.deliveredTo,
    });
  }

  switch (outcome.reason) {
    case 'NO_BINDING':
      return jsonContent(
        {
          sent: false,
          error: channel
            ? `No binding found for channel "${channel}"`
            : 'No adapter bindings found for this agent, and no direct message could be opened with you.',
          availableChannels: outcome.availableChannels,
          code: 'NO_BINDING',
        },
        true
      );
    case 'NO_ACTIVE_SESSIONS':
      return jsonContent(
        {
          sent: false,
          error: channel
            ? 'No active chat sessions found. The user must message the bot first to establish a chat.'
            : 'No active chat sessions found, and no direct message could be opened with you. The user must message the bot first to establish a chat.',
          availableAdapters: outcome.availableAdapters,
          code: 'NO_ACTIVE_SESSIONS',
        },
        true
      );
    case 'INITIATE_NOT_ALLOWED':
      // This verb always INITIATES a message — it is never how an agent replies
      // to an inbound chat message (replies to a <relay_context> turn are
      // forwarded automatically by the runtime adapter, see context-builder.ts).
      // So a false canInitiate on the resolved binding unconditionally blocks
      // this call; it never blocks the automatic reply-forwarding path.
      return jsonContent(
        {
          sent: false,
          error:
            "This integration doesn't allow the agent to start conversations; reply routing still works.",
          code: 'INITIATE_NOT_ALLOWED',
          bindingId: outcome.bindingId,
          adapterId: outcome.adapterId,
        },
        true
      );
    case 'SEND_FAILED':
      return jsonContent({ sent: false, error: outcome.error, code: 'SEND_FAILED' }, true);
    case 'NOT_OWNER_ALONE':
    case 'TARGET_CHANGED':
      // A turn that read outside words sends only to the chat it was checked against.
      return targetChanged(outcome.reason);
    case 'RELAY_DISABLED':
    case 'BINDINGS_DISABLED':
    case 'NOT_OPTED_IN':
      // Unreachable from this tool: relay and bindings are checked before the
      // pipeline is called, and `agent.note` is declared `always`, never opt-in.
      // Answered rather than thrown, because a refusal an agent cannot parse is
      // worse than one that is merely uninformative.
      return jsonContent(
        { sent: false, error: 'Binding system not available', code: 'BINDINGS_DISABLED' },
        true
      );
  }
}

/** The answer when a marked turn's message would go somewhere it was not checked to go. */
function targetChanged(code: 'NOT_OWNER_ALONE' | 'TARGET_CHANGED') {
  return jsonContent(
    {
      sent: false,
      error:
        'The chat this would go to changed since it was checked, so nothing was sent. Try again.',
      code,
    },
    true
  );
}

/**
 * Send a message to a user — on a bound external integration when one can carry
 * it, and otherwise in the caller's direct message with the operator.
 *
 * @param deps - Tool dependencies.
 * @param identity - Server-injected sender identity; its `agentId` selects the
 *   caller's own integration bindings (never taken from tool args)
 */
export function createRelayNotifyUserHandler(deps: AgentToolDeps, identity: SenderIdentity) {
  return async (args: { message: string; channel?: string }) => {
    const err = requireRelay(deps);
    if (err) return err;
    const reach = deps.relayReach;
    if (!reach) {
      return jsonContent(
        { error: 'The relay tools have nothing wired to reach.', code: 'RELAY_UNWIRED' },
        true
      );
    }
    if (!deps.bindingRouter || !deps.bindingStore) {
      return jsonContent(
        { error: 'Binding system not available', code: 'BINDINGS_DISABLED' },
        true
      );
    }

    const agentId = identity.agentId;
    if (!agentId) {
      return jsonContent(
        {
          error:
            'This session is not a registered agent, so it has no integration bindings to notify through.',
          code: 'NOT_AN_AGENT',
        },
        true
      );
    }

    const callingSession = identity.sessionId?.();
    // A turn that read outside words was checked against one chat (`notify-target.ts`): it sends
    // there and nowhere else, whichever chat is most recent by now.
    const checked = takeCheckedNotifyTarget(callingSession, args);
    // The chat this very call's check found, which a person's yes was bound to. The chat's shared
    // record must name that one: a parallel identical call may have written another since.
    const own = checkedCallTarget(args);
    const sameAsOwn =
      own === undefined
        ? checked === null || checked === undefined
        : typeof checked === 'object' &&
          checked !== null &&
          checked.bindingId === own.bindingId &&
          checked.chatId === own.chatId;
    // A later check found another chat, or a marked call's check is gone (an identical call took
    // it, or it was dropped): nothing says where this may go, so it goes nowhere.
    if (
      checked === 'changed' ||
      !sameAsOwn ||
      (checked === undefined && notifyTurnMarked(callingSession, identity.agentPath))
    ) {
      noteNotifyRefused(callingSession);
      return targetChanged('TARGET_CHANGED');
    }

    // Delivered here rather than from inside `notify` because the answer this
    // tool owes the agent depends on WHERE the note landed, and the wording
    // differs between a chat integration and a DorkOS DM. It holds every relay
    // seam already, so it runs the shared delivery and hands the outcome to the
    // pipeline to record.
    const outcome = await reach.deliverOverRelay(
      {
        agentId,
        message: args.message,
        policy: 'always',
        // The same server-injected principal every other send tool uses — a
        // bare agentId is not a relay subject and would match no access rule.
        fromPrincipal: identity.subject,
        ...(args.channel ? { channel: args.channel } : {}),
        dmFallback: true,
        ...(callingSession && { fromSessionId: callingSession }),
        // Tied to the chat its check found; the words keep a mark only when the turn has one.
        ...(checked !== undefined
          ? {
              expectTarget: checked,
              marked: notifyTurnMarked(callingSession, identity.agentPath),
            }
          : {}),
      },
      {
        relayCore: deps.relayCore,
        bindingStore: deps.bindingStore,
        bindingRouter: deps.bindingRouter,
        ...(deps.adapterManager ? { adapterManager: deps.adapterManager } : {}),
        ...(deps.bridgeStore ? { bridgeStore: deps.bridgeStore } : {}),
        ...(deps.notifyDm ? { notifyDm: deps.notifyDm } : {}),
      }
    );

    // A note sent from a running beat, outside `end_beat`, is counted (spec
    // `heartbeats` §8). Nothing is blocked: the count is how a person sees it.
    reach.noteBeatBypass(identity.sessionId?.());
    const manifest = deps.meshCore?.get(agentId);
    reach.notifyAgentNote(
      {
        agentId,
        agentName: manifest?.displayName ?? manifest?.name ?? 'An agent',
        message: args.message,
      },
      outcome
    );

    return answerFor(outcome, args.channel);
  };
}
