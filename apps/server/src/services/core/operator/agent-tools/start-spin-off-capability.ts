/**
 * `session_start` as a capability, `chat.start_spin_off` (spec
 * `computer-side-starts-alone` §5.1, C9b): it left the hand gate, and the
 * registry now gates it on both MCP servers under this same name.
 *
 * What a person or an agent sees does not change:
 *
 * - **Name, words and input.** It keeps its MCP tool name, description and input
 *   (`lib/session-start/input.ts`); an unknown argument is still dropped, and
 *   the search hint still comes from the description.
 * - **The gate.** Gated by its old tool name (`gateActionId`), so a stored
 *   setting, an approval, the card, the protected-folder check before the gate
 *   and the audit name keep that id. Tier, area, card title and fields are the
 *   hand table's row.
 * - **Who it runs as.** The agent the registry verified: in session, the
 *   session's agent; on the external `/mcp` server, the agent its token names.
 *   One that presented an identity nobody could verify is not an agent, and is
 *   refused.
 * - **The level.** The calling chat's live facts come only from the in-session
 *   server's own frozen `sessionTurnFacts`, never from input; every other
 *   surface has none, which means no chat: not Full, and the agent's own stop
 *   (Security S2). Whether the call came through a card is the gate's own view
 *   (`permissionAsked`), never resolved again in the handler.
 * - **Who is offered it.** Claude Code's in-session server and the external
 *   `/mcp` server; the loopback listener hides it from Codex, OpenCode and Doe
 *   ({@link START_SPIN_OFF_TOOL_NAMES}) until C12c.
 *
 * The handler stays with the launch path it drives and is handed in through
 * `AgentToolDeps.coreReach`; with nothing wired the tool refuses.
 *
 * @module services/core/operator/agent-tools/start-spin-off-capability
 */
import { z } from 'zod';
import { SessionStartInputShape } from '../../../../lib/session-start/input.js';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import { coreReachOf } from './core-tool-reach.js';

/** `session_start`'s MCP name, which the loopback listener hides until C12c. */
export const START_SPIN_OFF_TOOL_NAMES = ['session_start'] as const;

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/** `session_start`'s description, which the model reads. */
export const START_SPIN_OFF_DESCRIPTION =
  'Start a new session of your own (it runs as you) with a first message, in a folder, and ' +
  'return its id at once (the session then works on its own). Optionally on a named account (the account usage ' +
  'tool lists them), which the account policy must allow. Without Flow, only an account a ' +
  'person let agents pick in Settings, never the main sign-in or DorkOS credits. Leave ' +
  'account out and the usual account is used. The session runs at your own permission level unless you ask for a lower one; a ' +
  'higher one is refused, and never above what a person set for you. From your own chat ' +
  'at Full autonomy, with nothing outside in view, it starts at Full; otherwise Full ' +
  'autonomy is granted only when named in permissionMode. ' +
  'At most 8 sessions started this way run at once; one more is started anyway and its ' +
  'first turn waits for a free slot (`status: "waiting"`, with its place). Give it a ' +
  'short `title`. When one of ' +
  'your chats already holds the ticket or PR it is for, that chat comes back instead ' +
  '(see `claim`). The result ' +
  'has `link`, a ready markdown link to the chat: when you tell a person about it, use ' +
  'that link, never the id. Idle chat records are reclaimed at the Claude Code record cap. ' +
  'If all records are busy, the start is refused with session_capacity_reached; ' +
  'the tool that lists running chats reports capacity and the same wait message. ' +
  'Do not restart the server.';

/**
 * Who is calling, from what the registry verified, never from the input: the verified agent's
 * home, and the calling chat's live facts only when the in-session server handed them in.
 *
 * @param context - What the registry verified about this call.
 */
function callerOf(context: CapabilityHandlerContext) {
  const identity = context.identity && !context.identity.inactive ? context.identity : undefined;
  if (!identity) return undefined;
  // Forwarded by the registry only from the in-session server (`surface.ts`): absent anywhere
  // else, so `/invoke`, `dorkos call` and the external server never name a chat.
  const facts = context.mcpServer === 'in-session' ? context.sessionTurnFacts : undefined;
  return {
    agentPath: identity.agentPath,
    // The gate's own view: a call that came through a card passes no Full on unnamed.
    raisedCard: context.permissionAsked === true,
    ...(facts
      ? {
          runtime: facts.runtime ?? '',
          ...(context.sessionId ? { sessionId: context.sessionId } : {}),
          ...(facts.runningMode ? { permissionMode: facts.runningMode } : {}),
          ...(facts.chosenFull ? { chosenFull: true } : {}),
          ...(facts.neverAsks ? { neverAsks: true } : {}),
        }
      : {}),
  };
}

/** `session_start`, on the in-session and external MCP servers. */
export const chatStartSpinOffToolsDomain: CapabilityDomain = {
  name: 'chat',
  capabilities: [
    defineCapability({
      id: 'chat.start_spin_off',
      gateActionId: 'session_start',
      title: 'Start a spin-off chat',
      description: START_SPIN_OFF_DESCRIPTION,
      // Starts work that runs on its own and can spend an account: an agent action a person can
      // switch to Ask or Blocked; nothing is lost if it goes wrong (the chat can be stopped).
      tier: 'act',
      area: 'agents',
      // What the card grants: where, on whose bill, with what power, as whom, and to do what.
      approvalDisplayFields: ['cwd', 'account', 'permissionMode', 'agentPath', 'prompt'],
      auditAction: 'mcp.session_start',
      input: z.object(SessionStartInputShape),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'session_start',
          servers: ['in-session', 'external'],
          unknownArguments: 'drop',
          searchHintFrom: 'description',
        },
      },
      invoke: async (deps, input, context) => {
        const tools = deps.operatorDeps;
        if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
        let reach;
        try {
          reach = coreReachOf(tools);
        } catch (err) {
          throw new CapabilityToolError({ error: (err as Error).message, code: 'CORE_UNWIRED' });
        }
        const caller = callerOf(context);
        return unwrapMcpEnvelope(await reach.startSpinOff(tools, input as never, () => caller));
      },
    }),
  ],
};
