/** Prepare and hand off the ordinary OpenCode prompt after leased registration. */
import type { OpencodeClient } from '@opencode-ai/sdk';
import {
  PackageCommandUnavailableError,
  type AgentRegistryPort,
  type MessageOpts,
} from '@dorkos/shared/agent-runtime';
import type { SessionSettings } from '@dorkos/shared/types';
import { homeOf } from '@dorkos/shared/agent-facts';
import { turnShownTools } from '../../shared/policy/turn-tools-held.js';
import { logger } from '../../../../lib/logger.js';
import { runtimeFacts } from '../../agent-facts.js';
import type { ConnectorRuntimeMcpInjection, ConnectorRuntimeTools } from '../../connector-tools.js';
import type { AccountsAccessContext } from '../../shared/accounts-access-context.js';
import { creditsPromptModel } from '../credits-mode.js';
import { creditsModelIdOf, type OpenCodeSidecarPlan } from '../credits-sidecar.js';
import { baseModelId } from '../../../../lib/credits/model-match.js';
import type { EnsureManagedResult } from '../mcp/mcp-manager.js';
import { keepDorkosAsks } from '../messaging/keep-asks.js';
import type { OpenCodeCommandInputReceipts } from '../messaging/command-input-receipts.js';
import { buildOpenCodeTurnParts } from '../messaging/turn-context.js';
import {
  openCodeTurnBody,
  parseModelSelection,
  recordOpenCodeTurn,
} from '../messaging/turn-input.js';
import type { OpenCodeContextWindows } from '../providers/context-windows.js';
import type { OpenCodeCommandRequest } from './command-request.js';
import type { firstOpenCodeResponse } from './first-response.js';
import { sessionDirectoryOf } from '../sessions/session-directory.js';
import { verifyPackageCommandAttachments } from '../../../../lib/uploads/package-command-attachments.js';

interface PromptTurn {
  sessionId: string;
  content: string;
  cwd: string;
  forAgent: string | undefined;
  settings: SessionSettings;
  opts: MessageOpts | undefined;
}

export interface PromptDispatch {
  /** Required when the prompt is tracking a first model response. */
  response?: ReturnType<typeof firstOpenCodeResponse>;
  command?: OpenCodeCommandRequest;
  client: OpencodeClient;
  ocSessionId: string;
  managed: EnsureManagedResult;
  /** Advisory names from the bound tool list, read only for a managed DorkOS entry. */
  offeredAgentTools?: ConnectorRuntimeMcpInjection['offeredAgentTools'];
  plan: OpenCodeSidecarPlan;
  publishToolTurn: () => void;
}

interface PromptDependencies {
  checkChoice?: () => void;
  attempt?: (plan: OpenCodeSidecarPlan) => () => void;
  commandInputs?: OpenCodeCommandInputReceipts;
  directoryByOcId: Map<string, string>;
  contextWindows: OpenCodeContextWindows;
  accountsAccess: AccountsAccessContext;
  getMeshCore: () => AgentRegistryPort | undefined;
  getConnectorRuntimeTools: () => ConnectorRuntimeTools | undefined;
}

/**
 * Send the fully prepared native prompt with live tool facts at its synchronous handoff.
 * Only ordinary prompts confirmed by the sidecar can report a helper restriction.
 */
export async function dispatchOpenCodePrompt(
  { sessionId, content, cwd, forAgent, settings, opts }: PromptTurn,
  {
    client,
    ocSessionId,
    managed,
    offeredAgentTools,
    plan,
    publishToolTurn,
    command,
    response,
  }: PromptDispatch,
  {
    checkChoice,
    attempt,
    commandInputs,
    directoryByOcId,
    contextWindows,
    accountsAccess,
    getMeshCore,
    getConnectorRuntimeTools,
  }: PromptDependencies
): Promise<boolean | void> {
  const { dorkosApplied, connectorApplied } = managed;
  // OpenCode registers tools for this turn. A preflight carriesRoomTools check
  // could only describe the previous registration, if the directory had one.
  if (opts?.roomTurn && !dorkosApplied) {
    logger.warn('[rooms] this OpenCode turn has no way to post', {
      sessionId,
      cwd,
      reason: 'The DorkOS tool server did not connect for this turn.',
    });
  }
  // Build the prompt only after the leased MCP reconcile, so the room
  // verbs describe what this exact turn can actually call.
  // The agent this turn acts as — anchored, so a room worktree reads as its
  // agent and a room turn as nobody but the agent it is for (DOR-2091).
  const agentPath = homeOf(runtimeFacts().home(cwd, forAgent));
  const agentContext = await buildOpenCodeTurnParts(
    cwd,
    dorkosApplied,
    agentPath,
    !!opts?.roomTurn,
    undefined,
    dorkosApplied ? await offeredAgentTools?.() : undefined,
    turnShownTools({ ids: [sessionId], runId: opts?.runId }).blockedNote,
    command || opts?.packageCommand ? undefined : opts?.namedHomeSkill
  );
  // The prepared plan supplies the exact or compatible credits id.
  const model =
    plan.mode === 'credits'
      ? creditsPromptModel(settings.model, plan)
      : parseModelSelection(settings.model);
  const agent = agentPath ? getMeshCore()?.getByPath(agentPath) : undefined;
  const tools = connectorApplied ? getConnectorRuntimeTools() : undefined;
  const accessContext =
    tools && agent
      ? await accountsAccess.select(tools, agent.id, sessionId, {
          serviceCatalog: dorkosApplied,
        })
      : undefined;
  const turnOpts = accessContext
    ? {
        ...opts,
        additionalContext: [...(opts?.additionalContext ?? []), accessContext.entry],
      }
    : opts;
  // The model's window, so a small one gets a trimmed system prompt (DOR-2839).
  const at = await sessionDirectoryOf(directoryByOcId, client, ocSessionId);
  // A project's opencode.json must not switch DorkOS's asks off (DOR-4394),
  // and the model is told whenever its session refuses helpers (DOR-4447).
  const checked = await keepDorkosAsks(client, ocSessionId, at, turnOpts);
  const window = await contextWindows.lookup(client, at, model?.providerID, model?.modelID);
  const body = openCodeTurnBody(content, checked.options, agentContext, window, model, at);
  const selection = opts?.packageCommand;
  const attachments = selection?.attachments;
  if (command && attachments?.length) {
    const verified = await verifyPackageCommandAttachments(at, attachments);
    if (!verified) throw new PackageCommandUnavailableError();
    body.parts.unshift({
      type: 'text',
      text: verified.note,
      synthetic: true,
    });
  }
  const ocMessageId = await command?.bind(ocSessionId, body);
  if (command && ocMessageId && selection?.selectedInput !== undefined) {
    try {
      if (!commandInputs) throw new Error('Command input receipts are unavailable.');
      const scope = { sessionId, ocSessionId, ocMessageId, directory: at };
      commandInputs.prepare(scope, {
        content: selection.selectedInput,
        name: selection.name,
        reference: selection.reference,
        ...(attachments && { attachments }),
      });
      command.discardIfUnsent(() => commandInputs.discardUnsent(scope));
    } catch {
      logger.warn('[OpenCodeRuntime] could not keep the selected command input', { sessionId });
      throw new PackageCommandUnavailableError();
    }
  }
  checkChoice?.();
  // A legacy sidecar default never confirms a different saved choice.
  const requested = creditsModelIdOf(settings.model);
  const matchesChoice =
    plan.mode === 'credits'
      ? requested !== undefined && model && baseModelId(requested) === baseModelId(model.modelID)
      : model && settings.model === `${model.providerID}/${model.modelID}`;
  const selected = matchesChoice ? model : undefined;
  if (attempt && !response)
    throw new Error('OpenCode could not start this turn. Send your message again.');
  const first = attempt && response?.begin(selected, () => attempt(plan), ocMessageId);
  const input = first ? { ...body, messageID: first.messageID } : body;
  // Context keeps the exact system text and parts under the original DorkOS message ID.
  recordOpenCodeTurn(sessionId, input, turnOpts, settings);
  publishToolTurn();
  if (command) {
    selection?.beforeNativeDispatch?.();
    command.send(ocSessionId, () => {
      first?.accept();
      accessContext?.commit();
    });
    return;
  }
  const prompted = await client.session.promptAsync({
    path: { id: ocSessionId },
    body: input,
  });
  if (prompted.error !== undefined)
    throw new Error(`OpenCode session.promptAsync failed: ${JSON.stringify(prompted.error)}`);
  if (prompted.response?.status === 204) first?.accept();
  accessContext?.commit();
  return checked.explainHelpersOff;
}
