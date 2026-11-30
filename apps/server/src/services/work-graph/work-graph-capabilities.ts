/**
 * `work-graph.record-pr` (DOR-5264): a chat says "I opened this pull request,
 * and I work on these tickets", and the work graph records an `opened` link
 * to the pull request and a `works_on` link to each ticket.
 *
 * `scripts/open-pr.sh` calls it after a pull request exists, with
 * `dorkos call`, from the chat's own shell. It has no MCP tool; it is reached
 * through the generic HTTP invoke route, the path `dorkos call` rides.
 *
 * ## The chat comes from the caller's own token, never from the request
 *
 * The input holds no chat, and an unknown field is refused. The chat is the one
 * a live process holding the presented identity token runs
 * (`AgentIdentity.chatId`, `core/agent-identity/token-chats.ts`), and only that
 * chat's own processes carry the token. A session or runtime principal id the surface set beside it must
 * agree with it, or the call is refused rather than one of them picked.
 *
 * ## Only a chat's own turn, right now
 *
 * Refused as `NOT_A_CHAT_TURN` by the shared check (`callerChatOf`,
 * `core/capabilities/context/caller-chat.ts`), the same one the `chat-turn` caller
 * bar runs: no identity, an inactive one, a token that names no chat, a chat
 * that is not mid-turn, and a chat whose agent is not the token's. The chat is
 * resolved through recorded re-keys, so a re-keyed chat's links land on its
 * current id.
 *
 * ## References
 *
 * The pull request must be one `parseEntityRef` reads as a pull request, or
 * the whole call is refused. Tickets are recorded one by one: each one
 * `parseEntityRef` reads as a ticket is written, and the rest come back by
 * name, so one stray word never costs the `opened` link. The links are
 * append-only, so the caller sends only tickets it is sure of.
 *
 * Each link carries the turn's marks, read live at the call: a pull request
 * body a stranger wrote can name tickets, and the graph shows that it did.
 *
 * @module services/work-graph/work-graph-capabilities
 */
import { z } from 'zod';
import { entityRef, parseEntityRef, type EntityRef } from '@dorkos/shared/entity-ref';
import {
  callerChatOf,
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import type { ChatTurnPorts } from '../core/capabilities/context/caller-chat.js';
import type { TurnMarks } from '../core/turn-power/turn-marks.js';
import type { WorkLinkStore } from './work-link-store.js';

/** The most tickets one call records. */
export const RECORD_PR_MAX_TICKETS = 25;

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** What `work-graph.record-pr` reads (DOR-5264): the chat-turn check's reads, and these. */
    workGraphDeps?: ChatTurnPorts & {
      /** The installed link store, or `null` before startup installs it. */
      store(): WorkLinkStore | null;
      /** The marks the chat's running turn carries. */
      marksOf(chatId: string, agentPath: string): TurnMarks;
    };
  }
}

function requireDeps(deps: CapabilityDeps) {
  if (!deps.workGraphDeps) throw new Error('The work graph is unavailable.');
  return deps.workGraphDeps;
}

function notAChatTurn(why: string): CapabilityToolError {
  return new CapabilityToolError({
    code: 'NOT_A_CHAT_TURN',
    error: `Only a DorkOS chat's own turn can record this: ${why}`,
  });
}

const RefusedTicketSchema = z.object({ ref: z.string(), reason: z.string() });

/** Record a pull request a chat opened, and the tickets it works on. */
export const workGraphDomain: CapabilityDomain = {
  name: 'work-graph',
  assertDeps: requireDeps,
  capabilities: [
    defineCapability({
      id: 'work-graph.record-pr',
      title: 'Record a pull request this chat opened',
      tier: 'act',
      area: null,
      areaNote: 'it records only what the calling chat itself did',
      description:
        'Record that this chat opened a pull request and works on the tickets it names. The chat is the one whose token makes the call. A pull request that is not one is refused; each ticket that is not one is returned, and the rest are recorded.',
      input: z
        .object({
          pr: z
            .string()
            .min(1)
            .max(300)
            .describe('The pull request: its GitHub URL, owner/repo#42 or PR #42.'),
          tickets: z
            .array(z.string().min(1).max(300))
            .max(RECORD_PR_MAX_TICKETS)
            .default([])
            .describe('The tickets it works on: DOR-1234 or a Linear issue URL.'),
        })
        .strict(),
      output: z.object({
        ok: z.literal(true),
        chat: z.string(),
        pr: z.string(),
        tickets: z.array(z.string()),
        refused: z.array(RefusedTicketSchema),
      }),
      surfaces: {},
      invoke: async (deps, input, context) => {
        const graph = requireDeps(deps);
        const caller = await callerChatOf(graph, context);
        if (!caller.ok) throw notAChatTurn(caller.why);
        const { chatId, agentPath } = caller;
        const pr = parseEntityRef(input.pr);
        if (!pr.ok || pr.value.kind !== 'pr')
          throw new CapabilityToolError({
            code: 'INVALID_PR',
            error: `${input.pr} is not a pull request reference.`,
          });
        const store = graph.store();
        if (!store) throw new Error('The work graph is unavailable.');
        const chat = entityRef('chat', chatId);
        if (!chat.ok) throw notAChatTurn('the chat id has no reference form.');
        const turnMarks = graph.marksOf(chatId, agentPath);
        const link = (relation: 'opened' | 'works_on', to: EntityRef) =>
          store.record({
            from: chat.value,
            relation,
            to,
            source: 'open-pr',
            recordingChatId: chatId,
            turnMarks,
          });
        const opened = link('opened', pr.value);
        if (!opened.ok) throw new Error(`The pull request link was refused (${opened.reason}).`);
        const tickets: string[] = [];
        const refused: z.infer<typeof RefusedTicketSchema>[] = [];
        for (const raw of input.tickets) {
          const ticket = parseEntityRef(raw);
          if (!ticket.ok || ticket.value.kind !== 'ticket') {
            refused.push({ ref: raw, reason: ticket.ok ? 'not-a-ticket' : ticket.reason });
            continue;
          }
          const written = link('works_on', ticket.value);
          if (written.ok) tickets.push(ticket.value.id);
          else refused.push({ ref: raw, reason: written.reason });
        }
        return { ok: true as const, chat: chat.value.id, pr: pr.value.id, tickets, refused };
      },
    }),
  ],
};
