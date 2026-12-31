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
 * - **Refused before the card.** An agent with no chat that asks for more than its own level is
 *   refused before the gate, so nobody is asked to allow a start that cannot run.
 * - **Who it runs as.** The agent the registry verified: in session, the
 *   session's agent; on the external `/mcp` server, the agent its token names.
 *   One that presented an identity nobody could verify is not an agent, and is
 *   refused.
 * - **The level.** Claude Code supplies its own frozen `sessionTurnFacts`.
 *   A native runtime needs its exact live turn. An operator without a chat
 *   keeps the agent's own stop. Whether the call came through a card is the gate's own view
 *   (`permissionAsked`), never resolved again in the handler.
 * - **Who is offered it.** Claude Code's in-session server, the external
 *   `/mcp` server, and Codex, OpenCode and Doe through the loopback tools port
 *   (C12c), each native call pinned to its live turn.
 *
 * The handler stays with the launch path it drives and is handed in through
 * `AgentToolDeps.coreReach`; with nothing wired the tool refuses.
 *
 * @module services/core/operator/agent-tools/start-spin-off-capability
 */
import { z } from 'zod';
import { RuntimeToolContextUnavailableError } from '@dorkos/shared/connections-lease';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { SessionStartInputShape } from '../../../../lib/session-start/input.js';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import type { ConnectorRuntimePrincipalPort } from '../../connections-lease/index.js';
import { preparationOf, SPIN_OFF_ID } from './prepare-spin-off.js';
import { coreReachOf, type CoreToolReach } from './core-tool-reach.js';

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Resolve the invoking turn only for a native spin-off request. */
    spinOffTurn?: {
      resolve: ConnectorRuntimePrincipalPort['resolveToolTurn'];
      isFullLevel: (level: ReturnType<typeof levelOfMode>) => boolean;
    };
  }
}

/** The tool's input, as the registry and Claude Code's card both read it. */
const StartInput = z.object(SessionStartInputShape);

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/**
 * `session_start`'s description, which the model reads.
 *
 * @internal Exported for testing.
 */
export const START_SPIN_OFF_DESCRIPTION =
  'Start a new session of your own (it runs as you) with a first message, in a folder, and ' +
  'return its id at once (the session then works on its own). Optionally on a named account (the account usage ' +
  'tool lists them), which the account policy must allow. Without Flow, only an account a ' +
  'person let agents pick in Settings, never the main sign-in or DorkOS credits. Leave ' +
  'account out and the usual account is used. You may name your own permission level or a lower one; a ' +
  'higher one is refused, and never above what a person set for you. The session follows the ' +
  'level set for you as an agent, and `permission` in the result is the level it runs at. From your own chat ' +
  'at Full autonomy, with nothing outside in view, it starts at Full; otherwise Full ' +
  'autonomy is granted only when named in permissionMode. ' +
  'At most 8 sessions started this way run at once; one more is started anyway and its ' +
  'first turn waits for a free slot (`status: "waiting"`, with its place). Give it a ' +
  'short `title`. When one of ' +
  'your chats already holds the ticket or PR it is for, that chat comes back instead ' +
  '(see `claim`). The result ' +
  'has `link`, a ready markdown link to the chat: when you tell a person about it, use ' +
  'that link, never the id. Its `mark` is `carried` when your chat read words from outside ' +
  'your team: the new chat starts at once, but counts as having read them too, so some of ' +
  'its later steps ask a person. A start past a limit waits rather than being refused (up to ' +
  'a day for a free Claude agent). The tool that lists running chats reports both limits. ' +
  'Do not restart the server.';

/** Pin the applied level for this decision. A changed or ended turn cannot start the child. */
async function nativeCaller(deps: CapabilityDeps, context: CapabilityHandlerContext) {
  const proof = context.serverPrincipal;
  if (proof?.claims.kind !== 'runtime') return;
  const { runtime, canonicalSessionId, agentPath } = proof.claims;
  if (runtime !== 'codex' && runtime !== 'opencode' && runtime !== 'doe') return;
  // request_permission retains the principal and MCP retry channel when forwarding a call.
  const forwarded = !context.mcpServer && context.retryChannel === 'mcp-argument';
  if (context.mcpServer !== 'in-session' && !forwarded) return;
  const runtimes = deps.operatorDeps?.runtimeRegistry;
  const turn = deps.spinOffTurn;
  if (
    !turn ||
    !runtimes?.has(runtime) ||
    context.identity?.inactive ||
    context.identity?.agentPath !== agentPath ||
    context.sessionId !== canonicalSessionId
  ) {
    throw new RuntimeToolContextUnavailableError();
  }

  const owner = await turn.resolve(proof);
  const modes = runtimes.get(runtime).getCapabilities().permissionModes;
  const { effectiveMode, chosenMode, neverAsks, unattended, signal } = owner.read();
  if (!effectiveMode || !levelOfMode(modes, effectiveMode)) {
    throw new RuntimeToolContextUnavailableError();
  }
  return {
    agentPath,
    sessionId: canonicalSessionId,
    runtime,
    permissionMode: effectiveMode,
    chosenFull: turn.isFullLevel(levelOfMode(modes, chosenMode)),
    neverAsks,
    unattended,
    raisedCard: context.permissionAsked === true,
    async assertCurrent() {
      await owner.assertCurrent();
      const now = owner.read();
      if (
        signal.aborted ||
        context.signal?.aborted ||
        now.signal !== signal ||
        now.effectiveMode !== effectiveMode ||
        now.chosenMode !== chosenMode ||
        now.neverAsks !== neverAsks ||
        now.unattended !== unattended
      ) {
        throw new RuntimeToolContextUnavailableError();
      }
    },
  };
}

/**
 * Refuse a start above the level of an agent with no chat before a card is raised for it. A call
 * from a chat is left to the handler, which reads that chat's own level.
 */
async function refuseAboveLevel(
  deps: CapabilityDeps,
  input: Parameters<CoreToolReach['startSpinOff']>[1],
  context: CapabilityHandlerContext
): Promise<void> {
  if (context.serverPrincipal?.claims.kind === 'runtime') return;
  const caller = callerOf(context);
  if (!caller || 'runtime' in caller || !deps.operatorDeps) return;
  const refusal = await deps.operatorDeps.coreReach?.chatlessStartRefusal?.(
    deps.operatorDeps,
    input,
    caller.agentPath
  );
  if (refusal) throw new CapabilityToolError(refusal);
}

/** The mode a start will run at, by its parsed input, for the card the gate may raise next. */
const cardModes = new WeakMap<object, string>();

/** What is settled before the gate: a refusal above the level, and the mode the card names. */
async function beforeTheCard(
  deps: CapabilityDeps,
  input: Parameters<CoreToolReach['startSpinOff']>[1],
  context: CapabilityHandlerContext
): Promise<void> {
  await refuseAboveLevel(deps, input, context);
  const tools = deps.operatorDeps;
  if (!tools?.coreReach?.limitedStartMode) return;
  // Only the card's wording rides on this: the start works out and holds its own level. So a turn or
  // a level that cannot be settled here leaves the card showing what was asked.
  const caller = (await nativeCaller(deps, context).catch(() => undefined)) ?? callerOf(context);
  if (!caller) return;
  const mode = await tools.coreReach.limitedStartMode(tools, input, caller).catch(() => undefined);
  if (mode !== undefined) cardModes.set(input, mode);
}

/** Claude Code supplies its own frozen chat facts. An operator has only the verified home. */
function callerOf(context: CapabilityHandlerContext) {
  const identity = context.identity && !context.identity.inactive ? context.identity : undefined;
  if (!identity) return undefined;
  // Forwarded by the registry only from the in-session server (`surface.ts`): absent anywhere
  // else, so `/invoke`, `dorkos call` and the external server never name a chat.
  const facts = context.mcpServer === 'in-session' ? context.sessionTurnFacts : undefined;
  return {
    agentPath: identity.agentPath,
    ...(identity.chatId ? { tokenChat: identity.chatId } : {}),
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

/**
 * The level Claude Code's own card names for a start, asked before the call reaches the gate
 * (`runtimes/start-card.ts`): worked out as DorkOS's card works it out, from the same facts.
 *
 * @param read - The agent tools' dependencies, as they are when a call comes.
 */
export function startCardLevelFor(
  read: () => CapabilityDeps['operatorDeps']
): (
  input: unknown,
  caller: Pick<CapabilityHandlerContext, 'identity' | 'sessionId' | 'sessionTurnFacts'>
) => Promise<string | undefined> {
  return async (input, facts) => {
    const tools = read();
    const caller = callerOf({ ...facts, mcpServer: 'in-session' } as CapabilityHandlerContext);
    if (!tools?.coreReach?.limitedStartMode || !caller) return undefined;
    return tools.coreReach.limitedStartMode(tools, StartInput.parse(input), caller);
  };
}

/** `session_start`, on the in-session and external MCP servers. */
export const chatStartSpinOffToolsDomain: CapabilityDomain = {
  name: 'chat',
  capabilities: [
    defineCapability({
      id: SPIN_OFF_ID,
      gateActionId: 'session_start',
      title: 'Start a spin-off chat',
      description: START_SPIN_OFF_DESCRIPTION,
      // Starts work that runs on its own and can spend an account: an agent action a person can
      // switch to Ask or Blocked; nothing is lost if it goes wrong (the chat can be stopped).
      tier: 'act',
      area: 'agents',
      // What the card grants: where, on whose bill, with what power, as whom, and to do what.
      approvalDisplayFields: ['cwd', 'account', 'permissionMode', 'agentPath', 'prompt'],
      approvalView: (input) => {
        const mode = cardModes.get(input as object);
        return { ...(input as object), ...(mode !== undefined ? { permissionMode: mode } : {}) };
      },
      auditAction: 'mcp.session_start',
      input: StartInput,
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'session_start',
          servers: ['in-session', 'external'],
          unknownArguments: 'drop',
          searchHintFrom: 'description',
        },
      },
      refuseEarly: beforeTheCard,
      invoke: async (deps, input, context) => {
        const tools = deps.operatorDeps;
        if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
        let reach;
        try {
          reach = coreReachOf(tools);
        } catch (err) {
          throw new CapabilityToolError({ error: (err as Error).message, code: 'CORE_UNWIRED' });
        }
        try {
          const caller = (await nativeCaller(deps, context)) ?? callerOf(context);
          const preparation = preparationOf(context, input);
          return unwrapMcpEnvelope(
            await reach.startSpinOff(tools, input, () =>
              preparation && caller ? { ...caller, preparation } : caller
            )
          );
        } catch (err) {
          if (!(err instanceof RuntimeToolContextUnavailableError)) throw err;
          throw new CapabilityToolError({
            code: err.code,
            error: 'Could not confirm this turn’s permission level. Try again in a new message.',
          });
        }
      },
    }),
  ],
};
