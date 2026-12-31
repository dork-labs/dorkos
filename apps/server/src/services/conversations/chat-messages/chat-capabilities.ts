/**
 * The `chat` capability domain (spec `spin-off-chats` §1): `chat_send`,
 * `chat_read` and `chat_stop`, declared once each so every runtime gets them
 * through the DorkOS tools: Claude Code through its in-session server, Codex,
 * OpenCode and Doe through the authenticated runtime listener.
 *
 * ## The caller is the verified turn
 *
 * No tool takes a "from". The sending chat is `context.sessionId` and its
 * agent is `context.identity`, both read off the verified turn, so a message
 * can never claim another chat sent it. They are `in-session` only for the
 * same reason: the external `/mcp` server has no calling chat, so a sender
 * stamp there would be a lie, and a tool that could only refuse is not listed.
 * One more, `chat.view_received_message`, has no MCP tool at all: a script in a
 * chat's own turn reads one message sent to it (`chat-received-message.ts`).
 *
 * ## Permission
 *
 * Area `messages` ("Message other agents, and message you"), tier `act`,
 * Allowed in every preset, as the relay tools they replace were. Agents can
 * do what people can (the owner 2026-10-08): stopping another chat is the same
 * act as pressing its Stop button, recorded in the audit trail.
 *
 * @module services/conversations/chat-messages/chat-capabilities
 */
import { z } from 'zod';
import {
  CHAT_READ_TOOL,
  CHAT_SEND_TOOL,
  CHAT_STOP_TOOL,
  ChatDeliverySchema,
  ChatStateSchema,
  ChatMessageKindSchema,
  ChatMessageSenderSchema,
  ChatMessageStatusSchema,
} from '@dorkos/shared/chat-messages';
import { CHAT_MESSAGE_MAX } from '@dorkos/shared/chat-client-id';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import { chatRefMarkdownLink } from '@dorkos/shared/session-link';
import { type CapabilityHandlerContext } from '../../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import {
  CHAT_STOP_REASON_MAX,
  CHAT_SUMMARY_MAX,
  ChatMessageError,
  type ChatCaller,
  type ChatMessageService,
} from './chat-message-service.js';
import {
  CHAT_READ_MAX_LAST,
  CHAT_READ_MAX_MAX_CHARS,
  CHAT_READ_MIN_MAX_CHARS,
  readChat,
  type ChatReadDeps,
} from './chat-read.js';
import {
  markCallerTurnReadingChats,
  markCallerTurnWithSources,
} from '../../core/capabilities/mark-caller-turn.js';
import { chatHoldsOutsideText } from '../../core/turn-power/chat-outside-words.js';
import { viewReceivedMessageCapability } from './chat-received-message.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present when chats can message chats; gates the `chat` domain. */
    chatMessageDeps?: {
      /** Sends and stops. */
      service: Pick<ChatMessageService, 'send' | 'stopChat'>;
      /** Reads. */
      read: ChatReadDeps;
    };
  }
}

/** A refusal, as every chat tool answers one. */
const RefusalSchema = z.object({
  ok: z.literal(false),
  /** A stable code. */
  code: z.string(),
  /** A plain sentence for the calling agent. */
  error: z.string(),
});

/** Narrow the bag, throwing if the registry was composed without it. */
function requireChatDeps(deps: CapabilityDeps): NonNullable<CapabilityDeps['chatMessageDeps']> {
  if (!deps.chatMessageDeps) {
    throw new Error('Chat capability invoked without chatMessageDeps in the registry bag.');
  }
  return deps.chatMessageDeps;
}

/**
 * The calling chat, from the verified turn, or null when the call came from
 * somewhere with no chat or no agent.
 *
 * @param context - The invocation context.
 */
export function chatCallerOf(context: CapabilityHandlerContext): ChatCaller | null {
  if (!context.sessionId) return null;
  if (!context.identity || context.identity.inactive) return null;
  return { sessionId: context.sessionId, agentPath: context.identity.agentPath };
}

/** The refusal for a call with no calling chat. */
const NO_CHAT = {
  ok: false as const,
  code: 'NO_CHAT',
  error: 'Only an agent working in a chat can use this, so the other side knows who it is from.',
};

/** Run a chat tool, answering a {@link ChatMessageError} as a refusal. */
async function answer<T>(
  run: () => Promise<T>
): Promise<T | { ok: false; code: string; error: string }> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ChatMessageError) return { ok: false, code: err.code, error: err.message };
    throw err;
  }
}

/** The chat domain. */
export const chatDomain: CapabilityDomain = {
  name: 'chat',
  assertDeps: requireChatDeps,
  capabilities: [
    defineCapability({
      id: 'chat.send',
      title: 'Message another chat',
      description:
        'Send a message to another chat, the way a person types into it. `to` is a chat id ' +
        '(posts into that chat) or an agent id or `dork:agent:` reference (posts into your own ' +
        'DM chat with that agent, ' +
        'started if needed). The other side sees it came from you and this chat, never from the ' +
        'person. It waits until that chat’s current turn ends (delivery `queue`, the default); ' +
        '`steer` joins its running turn now, `interrupt` stops its turn and runs this next. ' +
        'Eligible room-seat chat ids receive private queued turns, never public posts. ' +
        'A busy room chat gets two minutes (an hour for an answer to its question); ' +
        'then the message fails and says why. ' +
        'Unsolicited messages require an unbridged room and leave one pending notice per sending agent. ' +
        'Bridged seats accept answers only to active unanswered messages they sent you. ' +
        'One answer may wait per ask; later writes are new messages. ' +
        'Bridged direct chats and scheduled runs stay closed. ' +
        'An idle chat starts at once unless its agent is paused. A paused agent’s message ' +
        'is held, not lost, and runs once the agent is resumed. Do not resend it. ' +
        'A message carries every source your chat ever read: the other chat may write back ' +
        'without asking only to the one app all of it came from. Start new work in a fresh ' +
        'chat; a long-lived one carries everything it ever read. ' +
        'Give a short `summary` (a few words) for ' +
        'the card the person sees. Use `replyTo` with a message id to answer a message another ' +
        'chat sent you. Their reply comes back as a new message in this chat. A queued result ' +
        'says how many messages are `ahead` of yours. The result names ' +
        'the chat (`chatTitle`) and gives `link`, a ready markdown link to it: when you tell a ' +
        'person, use that link, never the id.',
      tier: 'act',
      area: 'messages',
      approvalDisplayFields: ['to', 'summary', 'message'],
      input: z.object({
        to: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe('A chat id, an agent id, or a dork:agent: reference.'),
        message: z
          .string()
          .min(1)
          .max(CHAT_MESSAGE_MAX)
          .describe('What to say (markdown). Write it for a busy reader.'),
        summary: z
          .string()
          .max(CHAT_SUMMARY_MAX)
          .optional()
          .describe('A few words on what it is about, for the card the person sees.'),
        delivery: ChatDeliverySchema.optional().describe(
          '`queue` (default): wait for the turn to end. `steer`: join the running turn. ' +
            '`interrupt`: stop the running turn and run this next.'
        ),
        replyTo: z
          .string()
          .min(1)
          .optional()
          .describe('The id of a message another chat sent you, when this answers it.'),
      }),
      output: z.union([
        z.object({
          ok: z.literal(true),
          messageId: z.string(),
          chatId: z.string(),
          chatTitle: z.string().nullable(),
          link: z.string(),
          chatRef: z.string().nullable(),
          status: ChatMessageStatusSchema,
          position: z.number().int().positive().optional(),
          ahead: z.number().int().nonnegative().optional(),
          failureReason: z.string().optional(),
          note: z.string().optional(),
        }),
        RefusalSchema,
      ]),
      surfaces: {
        mcp: {
          toolName: CHAT_SEND_TOOL,
          servers: ['in-session'],
          annotations: { idempotentHint: false },
        },
      },
      invoke: async (deps, input, context) => {
        const caller = chatCallerOf(context);
        if (!caller) return NO_CHAT;
        return answer(async () => {
          const chatDeps = requireChatDeps(deps);
          const sent = await chatDeps.service.send(caller, input);
          // The chat it landed in, by name, so the agent can tell a person
          // where it went without its id (DOR-2824). A title that cannot be
          // read never fails a message that was already sent. A chat the
          // sender may not read (a person's own) comes back untitled.
          const chatTitle = (await chatDeps.read
            .maySeeTitle(caller, sent.chatId)
            .catch(() => false))
            ? await chatDeps.read
                .describe(sent.chatId)
                .then((described) => described.title)
                .catch(() => null)
            : null;
          return {
            ok: true as const,
            ...sent,
            chatTitle,
            link: chatRefMarkdownLink(sent.chatId, chatTitle),
            chatRef: dorkReferenceOrNull('chat', sent.chatId),
          };
        });
      },
    }),
    defineCapability({
      id: 'chat.read',
      title: 'Read another chat',
      description:
        'Read a chat’s state (running, needs-you, done, failed, stopped, paused-at-limit, idle, never-started); ' +
        'running includes queued messages that have not started yet. ' +
        'chat.startupFailure says why a spin-off never started. ' +
        'Read its messages, so you never read transcript files. By default you get only what is ' +
        'new since your last read (`since: "last-read"`), newest 10 at most. `last: n` reads the ' +
        'newest n instead; `since` also takes a message id or an ISO time. `include: "status"` ' +
        'is the cheapest check (no messages); `"tools"` adds one line per tool call. A long read ' +
        'is cut at `maxChars` (default 8000) and `cursor` continues it. `query` finds messages ' +
        'matching words. `yourMessages` lists your own latest messages to that chat: queued (with ' +
        'how many are ahead), working, delivered, replied, or failed (with why). You can read ' +
        'your own chat, the chat that started you, chats you ' +
        'started, and chats you have messaged or that messaged you. `chat.link` is a ready ' +
        'markdown link to the chat: when you tell a person about it, use that, never the id.',
      tier: 'observe',
      area: 'messages',
      input: z.object({
        chat: z.string().trim().min(1).max(200).describe('The chat id to read.'),
        since: z
          .string()
          .min(1)
          .optional()
          .describe('"last-read" (default), a message id, or an ISO time.'),
        last: z
          .number()
          .int()
          .min(1)
          .max(CHAT_READ_MAX_LAST)
          .optional()
          .describe('The newest n messages (default 10).'),
        include: z
          .enum(['text', 'tools', 'status'])
          .optional()
          .describe('"text" (default), "tools", or "status" (state only).'),
        maxChars: z
          .number()
          .int()
          .min(CHAT_READ_MIN_MAX_CHARS)
          .max(CHAT_READ_MAX_MAX_CHARS)
          .optional()
          .describe('A size budget in characters (default 8000).'),
        query: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe('Only messages matching these words.'),
        cursor: z
          .string()
          .min(1)
          .optional()
          .describe('The cursor a cut read returned, to continue it.'),
      }),
      output: z.union([
        z.object({
          ok: z.literal(true),
          chat: z.object({
            id: z.string(),
            title: z.string().nullable(),
            link: z.string(),
            agent: z.string().nullable(),
            state: ChatStateSchema,
            startupFailure: z.string().optional(),
          }),
          messages: z.array(
            z.object({
              id: z.string(),
              from: z.enum(['person', 'agent', 'chat', 'room']),
              sender: ChatMessageSenderSchema.optional(),
              room: z
                .object({
                  id: z.string(),
                  name: z.string().optional(),
                  author: z.string().optional(),
                })
                .optional(),
              kind: ChatMessageKindSchema.optional(),
              at: z.string().optional(),
              text: z.string(),
              tools: z.array(z.string()).optional(),
              trimmed: z.literal(true).optional(),
            })
          ),
          more: z.boolean(),
          cursor: z.string().optional(),
          yourMessages: z
            .array(
              z.object({
                id: z.string(),
                status: ChatMessageStatusSchema,
                sentAt: z.string(),
                summary: z.string().optional(),
                position: z.number().int().positive().optional(),
                ahead: z.number().int().nonnegative().optional(),
                stillWaiting: z.string().optional(),
                failureReason: z.string().optional(),
              })
            )
            .optional(),
        }),
        RefusalSchema,
      ]),
      surfaces: {
        mcp: {
          toolName: CHAT_READ_TOOL,
          servers: ['in-session'],
          annotations: { idempotentHint: false },
        },
      },
      invoke: async (deps, input, context) => {
        const caller = chatCallerOf(context);
        if (!caller) return NO_CHAT;
        return answer(async () => {
          const read = await readChat(requireChatDeps(deps).read, caller, input);
          // Another chat's words carry where that chat's words came from (fewer-asks §8.2.1).
          if (input.include !== 'status') {
            markCallerTurnReadingChats(context, [input.chat], 'chat.read');
          }
          return { ok: true as const, ...read };
        });
      },
    }),
    defineCapability({
      id: 'chat.stop',
      title: 'Stop another chat',
      description:
        'Stop another chat’s running turn, as its Stop button does. Messages other chats queued ' +
        'there are dropped; the person’s own queued messages stay and run next. The stopped chat ' +
        'shows "Stopped by <you> · <this chat>: <reason>", and the stop is in the audit trail. ' +
        'With no turn running, queued messages stay; ones not handed over yet are taken back. ' +
        'Give a short `reason`. You cannot stop your own chat: end your turn instead.',
      tier: 'act',
      area: 'messages',
      approvalDisplayFields: ['chat', 'reason'],
      input: z.object({
        chat: z.string().trim().min(1).max(200).describe('The chat id to stop.'),
        reason: z
          .string()
          .max(CHAT_STOP_REASON_MAX)
          .optional()
          .describe('Why, in a few plain words. The stopped chat shows it.'),
      }),
      output: z.union([
        z.object({
          ok: z.literal(true),
          stopped: z.boolean(),
          chatId: z.string(),
          droppedMessages: z.number().int().nonnegative(),
          note: z.string(),
        }),
        RefusalSchema,
      ]),
      surfaces: {
        mcp: {
          toolName: CHAT_STOP_TOOL,
          servers: ['in-session'],
          annotations: { idempotentHint: false },
        },
      },
      invoke: async (deps, input, context) => {
        const caller = chatCallerOf(context);
        if (!caller) return NO_CHAT;
        return answer(async () => ({
          ok: true as const,
          ...(await requireChatDeps(deps).service.stopChat(caller, input)),
        }));
      },
    }),
    // A script in a chat's own turn reads one message sent to it, with its sender (DOR-3040).
    viewReceivedMessageCapability({
      chatHoldsOutsideText,
      markCallerTurnReadingChats,
      markCallerTurnWithSources,
    }),
  ],
};
