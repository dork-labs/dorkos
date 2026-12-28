import {
  Doe,
  createCompaction,
  createBeatExtension,
  type Resources,
  type BeatRequest,
  type BeatResult,
  type JsonValue,
  type ModelMessage,
  type ScopedExecutionOptions,
} from '@dorkos/doe';
import type {
  AgentRuntime,
  AgentRegistryPort,
  ManagedMcpServerResolver,
  MessageOpts,
  SessionSettingsPort,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { DoeInferenceConfigSchema, type DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { clampModeToCeiling } from '@dorkos/shared/permission-semantics';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { recordRuntimeToolCall } from '../shared/tools/record-tool-use.js';
import { homeOf, readHomeManifest, turnAgentOf } from '@dorkos/shared/agent-facts';
import { runtimeFacts } from '../agent-facts.js';
import { agentRunsOnCredits } from '../../core/cloud/credits-model-gate.js';
import { chosenModeOfTurn } from '../shared/policy/turn-chosen-mode.js';
import { creditsRefusalEvent } from '../../core/cloud/credits-protocols.js';
import { childEnvironment } from '../shared/runtime-environment-config.js';
import { CREDITS_PROVIDER_ID } from '../shared/credits/environment.js';
import { turnReferenceEnv } from '../shared/references/turn-reference-env.js';
import type { ConnectorTurnLeaseSupervisorHandle } from '../connectors/connector-turn-lease-supervisor.js';
import { openConnectorTurn } from '../connectors/open-connector-turn.js';
import type { ConnectorRuntimeTools, ConnectorRuntimeMcpInjection } from '../connector-tools.js';
import { DOE_CAPABILITIES } from './runtime-constants.js';
import { DoeToolTurnContext } from './tool-turn/context.js';
import type { RuntimeEventQueue } from '../shared/session/event-queue.js';
import { DoeApprovals } from './approvals.js';
import { DoeTurnEvents, doeErrorEvent } from './turn.js';
import { assembleDoeHost, type DoeHostAssembly } from './tools.js';
import { assertDoeTurnFits } from './window-fit.js';
import { doeContextRecorder } from './turn-context-record.js';
import { verifyProfile, withProfileCheck } from './named-profile.js';
import { resolveDoeInference, freezeDoeInference, readProfiles } from './credentials.js';
import { chooseDoeCreditsInference } from './auto-model.js';
import type { DoeRuntimeOptions } from './doe-runtime.js';
import type { DoeSessionStore } from './session-store.js';
/** What a chat with no AI to run on says (credits not chosen, nothing configured). */
export const DOE_NOT_CONNECTED = 'Connect AI to use this agent.';

const ROOM_REPLY_REMINDER =
  'If your answer is for the room, use post_to_room to give a short plain-text reply to the addressed message. Use a reaction if acknowledgment is enough.';

function assistantParts(message: ModelMessage) {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return [];
  return message.content.filter(
    (part): part is Record<string, JsonValue> =>
      part !== null && typeof part === 'object' && !Array.isArray(part)
  );
}

function stoppedWithPrivateReply(messages: readonly ModelMessage[]): boolean {
  const last = messages.at(-1);
  return (
    last?.stopReason === 'stop' &&
    assistantParts(last).some(
      (part) => part.type === 'text' && typeof part.text === 'string' && part.text.trim()
    ) &&
    !messages.some(
      (message) =>
        message.role === 'toolResult' ||
        assistantParts(message).some((part) => part.type === 'toolCall')
    )
  );
}

/** The notice a chat gets when DorkOS's pick stands in for a model credits do not serve. */
function substitutionNotice(
  replaced: { from: string; fromName: string; toName: string },
  to: string
): StreamEvent {
  return {
    type: 'model_substituted',
    data: {
      from: replaced.from,
      fromName: replaced.fromName,
      to,
      toName: replaced.toName,
      reason: 'credits-not-covered',
    },
  };
}
export interface ActiveTurn {
  controller: AbortController;
  engine?: Doe;
  approvals: DoeApprovals;
  mode: string;
  extraContext: string[];
  done: Promise<void>;
  stopRequested: boolean;
  credits: boolean;
  settingsLoading: boolean;
}
export interface DoeTurnHostState {
  runtime: AgentRuntime;
  options: DoeRuntimeOptions;
  sessions: DoeSessionStore;
  settingsRevision: Map<string, number>;
  settingsPort?: SessionSettingsPort;
  mesh?: AgentRegistryPort;
  managedMcp?: ManagedMcpServerResolver;
  connectorTools?: ConnectorRuntimeTools;
  active: Map<string, ActiveTurn>;
  inference: () => DoeInferenceConfig | null;
  /** The model new chats prefer on credits; `null` lets DorkOS pick. */
  defaultModel: () => string | null;
  connected: (host: DoeHostAssembly) => void;
}
/** Execute one reserved turn; completion follows model, approval, MCP and bearer cleanup. */
export async function executeDoeTurn(
  hostState: DoeTurnHostState,
  input: {
    id: string;
    cwd: string;
    content?: string;
    opts?: MessageOpts;
    compact: boolean;
    beat?: {
      request: BeatRequest;
      settle: (result: BeatResult) => void;
    };
    turn: ActiveTurn;
    queue: RuntimeEventQueue<StreamEvent>;
    abortBeat: () => void;
  }
): Promise<void> {
  const { id, cwd, content, opts, compact, beat, turn, queue, abortBeat } = input;
  const controller = turn.controller;
  const isCurrent = () => hostState.active.get(id) === turn;
  let toolTurn: DoeToolTurnContext | undefined;
  let host: DoeHostAssembly | undefined;
  let binding: Awaited<ReturnType<ConnectorRuntimeTools['principals']['openTurn']>> | undefined;
  let supervisor: ConnectorTurnLeaseSupervisorHandle | undefined;
  let mapper: DoeTurnEvents | undefined;
  let reason = 'completed';
  try {
    const revision = hostState.settingsRevision.get(id) ?? 0;
    let persisted = await hostState.settingsPort?.getSessionSettings(id);
    controller.signal.throwIfAborted();
    if (revision !== (hostState.settingsRevision.get(id) ?? 0))
      persisted = hostState.sessions.get(id)!.session;
    turn.settingsLoading = false;
    const modeChoice =
      opts?.permissionMode ??
      persisted?.permissionMode ??
      hostState.sessions.get(id)!.session.permissionMode ??
      'default';
    const mode =
      opts?.permissionCeiling === undefined
        ? modeChoice
        : clampModeToCeiling(DOE_CAPABILITIES.permissionModes, modeChoice, opts.permissionCeiling);
    turn.mode = mode;
    const record = hostState.sessions.get(id)!;
    const verify = () =>
      verifyProfile(hostState.options.profiles ?? readProfiles, record, opts?.accountHint);
    verify();
    const agentPath = homeOf(runtimeFacts().home(cwd, turnAgentOf(opts)));
    const firstChoice = !record.inference && !compact && !beat;
    const savedModel = persisted?.model ?? record.session.model;
    let expectedModel = record.session.model;
    let notice: StreamEvent | undefined;
    // A settings PATCH writes Doe's row synchronously. Only a different model
    // invalidates preparation; a mode change still applies on the next turn.
    function checkChoice() {
      controller.signal.throwIfAborted();
      if (!firstChoice) return;
      const current = hostState.sessions.get(id);
      if (!isCurrent() || !current || current.session.model !== expectedModel)
        throw new Error('Your model changed. Send your message again.');
    }
    // The catalog id DorkOS froze, when it differs from what the chat named.
    let substituted: string | undefined;
    if (!record.inference) {
      const configured = hostState.inference();
      const manifest = agentPath ? await readHomeManifest(agentPath) : null;
      checkChoice();
      const creditsChosen =
        configured?.source === CREDITS_PROVIDER_ID ||
        agentRunsOnCredits(
          hostState.runtime,
          { id: manifest?.id, account: manifest?.account },
          false
        );
      const requested = opts?.model ?? savedModel;
      let frozen: DoeInferenceConfig;
      if (configured)
        frozen = freezeDoeInference({ config: configured, creditsChosen, model: requested });
      else if (!creditsChosen) throw new Error(DOE_NOT_CONNECTED);
      else {
        // Nothing configured on credits: DorkOS picks (ADR 261010-143211).
        // Best first: the chat's own model, its agent's, then the preference.
        const agentModel =
          manifest?.model && (manifest.runtime ?? 'doe') === 'doe' ? manifest.model : undefined;
        const candidates = [
          ...new Set(
            [requested, agentModel, hostState.defaultModel() ?? undefined].filter(
              (model): model is string => typeof model === 'string' && model.length > 0
            )
          ),
        ];
        const choice = await (
          hostState.options.chooseCreditsInference ?? chooseDoeCreditsInference
        )(candidates);
        checkChoice();
        frozen = choice.inference;
        if (choice.replaced) {
          const event = substitutionNotice(choice.replaced, frozen.model);
          if (firstChoice) notice = event;
          else queue.push(event);
        }
        // The chat keeps the catalog's own id (a `[1m]` variant, an agent's or the
        // preferred model), so every later turn names a model credits list.
        if (frozen.model !== requested) {
          substituted = frozen.model;
          if (!firstChoice) await hostState.runtime.updateSession(id, { model: frozen.model });
        }
      }
      record.inference = JSON.parse(JSON.stringify(frozen));
      if (!firstChoice) hostState.sessions.setInference(id, record.inference!);
    }
    const config = DoeInferenceConfigSchema.parse(record.inference);
    turn.credits = config.source === CREDITS_PROVIDER_ID;
    const room = opts?.additionalContext?.find((entry) => entry.kind === 'room_context')?.data;
    const localRoomAnswer =
      config.source === 'local' &&
      Boolean(room?.addressing.addressedNow || room?.addressing.answerOwed);
    const plainTextRoomReply = localRoomAnswer && opts?.roomTurn !== undefined;
    const modelChoice = record.session.accountId
      ? config.model
      : (substituted ?? opts?.model ?? persisted?.model ?? record.session.model ?? config.model);
    const model = await (hostState.options.resolveModel ?? resolveDoeInference)({
      ...config,
      model: modelChoice,
    });
    checkChoice();
    // Catalog limits can differ from setup metadata; persist the actual turn budget.
    record.inference = {
      ...config,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
    };
    if (!firstChoice) hostState.sessions.setInference(id, record.inference!);
    mapper = new DoeTurnEvents(
      id,
      model,
      (event) => queue.push(event),
      compact ? 'manual' : 'auto',
      () => hostState.sessions.models.costTotal(id)
    );
    let helperActor: AuditActor | undefined;
    mapper.onHelperTool = (call) => {
      try {
        const actor = (helperActor ??= spaceTurns().toolCalls.actorOf('doe', {
          ...(opts ?? {}),
          cwd,
        }));
        if (!actor) return;
        recordRuntimeToolCall(
          {
            runtime: 'doe',
            sessionId: id,
            toolCallId: call.callId,
            name: call.name,
            input: call.input,
            actor,
            helperId: call.helper,
          },
          call.failed ? 'failed' : 'ok'
        );
      } catch {
        // Recording is never worth a turn.
      }
    };
    let connectorInjection: ConnectorRuntimeMcpInjection | null = null;
    const opened =
      agentPath && hostState.mesh?.getByPath(agentPath) && hostState.connectorTools
        ? await openConnectorTurn(hostState.connectorTools, {
            runtime: 'doe',
            sessionId: id,
            agentPath,
            cwd,
            signal: controller.signal,
            isCurrent,
            readToolTurn: () => toolTurn?.read(),
            onLost: () => controller.abort(),
          })
        : null;
    if (opened) {
      binding = opened.binding;
      supervisor = opened.supervisor;
      connectorInjection = opened.injection;
    }
    host = await (hostState.options.assembleHost ?? assembleDoeHost)({
      sessionId: id,
      cwd,
      opts,
      plainTextRoomReply,
      full: mode === 'bypassPermissions',
      signal: controller.signal,
      agentPath,
      managedMcp: hostState.managedMcp,
      webFetchPolicy: {
        allowUrl: (url) =>
          ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password,
      },
      connectorInjection,
      mesh: hostState.mesh,
      ...(mode === 'bypassPermissions'
        ? {
            builderExecutionPolicy: {
              kind: 'unrestricted',
              // Through the turn allow-list, which admits DORKOS_SESSION_ID and the
              // agent and space references; Dork's builder env exists only at
              // Bypass, so only then does it carry them.
              environment: childEnvironment('doe', 'turn', {
                DORKOS_SESSION_ID: id,
                ...turnReferenceEnv(
                  agentPath ? hostState.mesh?.getByPath(agentPath)?.id : undefined
                ),
              }),
            } as const,
          }
        : {}),
      onEvent: mapper.receive,
      onChildStart: mapper.childStarted,
      onChildEnd: mapper.childEnded,
      window: { contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens },
    });
    controller.signal.throwIfAborted();
    hostState.connected(host);
    const { resources: base, registry } = host;
    let roomReminder: 'available' | 'pending' | 'spent' = 'available';
    const finishTurn: NonNullable<ScopedExecutionOptions['finishTurn']> = async (
      messages,
      signal
    ) => {
      if (roomReminder === 'pending') roomReminder = 'spent';
      if (roomReminder !== 'available' || signal.aborted || !stoppedWithPrivateReply(messages))
        return;
      if (!registry.selected().some((tool) => tool.name === 'post_to_room')) return;
      roomReminder = 'pending';
      return 'continue';
    };
    // Keep the reminder in the private model context only for the next Pi request.
    const loadSystem = async (): Promise<string> =>
      [
        await base.load(),
        ...turn.extraContext,
        ...(roomReminder === 'pending' ? [ROOM_REPLY_REMINDER] : []),
      ].join('\n\n');
    // What the engine loads is what the model is handed: recorded there, and nowhere earlier.
    const recordSystem = doeContextRecorder({ sessionId: id, opts, mode, content });
    const resources: Resources = {
      load: async () => recordSystem(await loadSystem()),
      beforeFile: base.beforeFile.bind(base),
      skills: base.skills.bind(base),
      loadSkill: base.loadSkill.bind(base),
    };
    const extensions = {
      ...createCompaction({ reserveTokens: model.maxOutputTokens, retainTurns: 2 }),
      runBeat: createBeatExtension(),
    };
    turn.engine = new Doe(
      {
        sessionId: id,
        workingDirectory: cwd,
        model: record.session.accountId ? withProfileCheck(model, verify) : model,
        store: hostState.sessions.models,
        resources,
        registry: host.registry,
        pathPolicy: host.pathPolicy,
        approve: turn.approvals.callback(
          mode,
          (event) => queue.push(event),
          controller.signal,
          opts?.unattended === true || opts?.unattendedApprovals === true,
          host.trustedHostToolNames,
          host.protectedRoots,
          opts?.permissionCeiling,
          opts?.runId
        ),
        onEvent: mapper.receive,
        extensions,
      },
      hostState.options.engineFactory
    );
    verify();
    supervisor?.assertUsable();
    if (!beat && !compact) {
      if (!firstChoice) hostState.sessions.message(id, content!, cwd, opts?.title);
      // Say plainly when the first request cannot fit, before the model is called (DOR-2839).
      assertDoeTurnFits({
        resources: await loadSystem(),
        tools: host.registry.selected(),
        content: content!,
        window: model,
      });
    }
    if (binding) {
      // From the turn's rules object; with none, every tool call of the turn is refused.
      const chosen = chosenModeOfTurn(DOE_CAPABILITIES.permissionModes, modeChoice, {
        sessionId: id,
        runId: opts?.runId,
        ceiling: opts?.permissionCeiling,
      });
      toolTurn = new DoeToolTurnContext(
        queue,
        controller.signal,
        isCurrent,
        chosen && {
          effectiveMode: mode,
          chosenMode: chosen.chosenMode,
          // Nobody to answer: the same two options Doe's own asks read (C10-5b).
          unattended: opts?.unattended === true || opts?.unattendedApprovals === true,
        }
      );
    }
    if (firstChoice) {
      // Keep the catalog open through host and resource preparation. A frozen
      // inference record narrows the menu, even before the first model request.
      checkChoice();
      if (substituted && opts?.model === undefined) {
        expectedModel = substituted;
        await hostState.runtime.updateSession(id, { model: substituted });
        checkChoice();
      }
      hostState.sessions.setInference(id, record.inference!);
      hostState.sessions.message(id, content!, cwd, opts?.title);
      if (notice) queue.push(notice);
    }
    if (beat)
      beat.settle(await turn.engine.runBeat({ ...beat.request, signal: controller.signal }));
    else if (compact) await turn.engine.compact({ signal: controller.signal });
    else {
      const result = await turn.engine.run(content!, {
        signal: controller.signal,
        ...(plainTextRoomReply ? { finishTurn } : {}),
      });
      if (result.stopReason === 'error') {
        const error = result.messages.at(-1)?.errorMessage;
        throw new Error(
          typeof error === 'string' ? error : 'The model could not finish this reply.'
        );
      }
      if (result.stopReason === 'aborted') reason = 'interrupted';
      else if (result.stopReason === 'length') reason = 'max_turns';
      else if (localRoomAnswer && !mapper.hasParentOutput && !result.approvalDenied) {
        // The room already knows which answers are owed. An overheard message can end quietly.
        throw new Error(
          'The model returned an empty reply. Try again or choose a different model.'
        );
      }
    }
  } catch (error) {
    if (controller.signal.aborted) reason = 'interrupted';
    else {
      reason = 'model_error';
      queue.push(creditsRefusalEvent(error) ?? doeErrorEvent(error));
    }
  } finally {
    toolTurn?.close();
    turn.approvals.close();
    supervisor?.stop();
    try {
      await host?.dispose();
    } catch (error) {
      reason = 'model_error';
      queue.push(doeErrorEvent(error));
    }
    if (binding && hostState.connectorTools) {
      try {
        await hostState.connectorTools.principals.revoke(
          binding.bindingId,
          controller.signal.aborted
            ? 'turn_cancelled'
            : reason === 'completed'
              ? 'turn_terminal'
              : 'runtime_failed'
        );
      } catch (error) {
        reason = 'model_error';
        queue.push(doeErrorEvent(error));
      }
    }
    try {
      if (mapper) hostState.sessions.update(id, {});
    } catch (error) {
      reason = 'model_error';
      queue.push(doeErrorEvent(error));
    }
    try {
      mapper?.finish(reason, turn.stopRequested);
    } catch (error) {
      queue.push(doeErrorEvent(error));
    } finally {
      queue.push({ type: 'done', data: { sessionId: id } });
      queue.end();
      beat?.request.signal?.removeEventListener('abort', abortBeat);
      if (isCurrent()) hostState.active.delete(id);
    }
  }
}
