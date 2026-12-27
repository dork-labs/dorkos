/** Turn-scoped structural connector authority for Claude Code MCP tools. */
import type { AgentRegistryPort } from '@dorkos/shared/agent-runtime';
import { homeOf } from '@dorkos/shared/agent-facts';
import { runtimeFacts } from '../agent-facts.js';
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type { AgentSession } from './agent-types.js';
import { readClaudeToolTurn, type ClaudeToolLaunchSettings } from './tool-turn/live-tool-turn.js';
import { queryModeChange } from './tool-turn/query-mode.js';
import type {
  OpenConnectorTurnResult,
  RevokeConnectorTurnReason,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import type { ConnectorRuntimeTools } from '../connector-tools.js';
import { logger } from '../../../lib/logger.js';
import { chatRenameReporter } from '../../core/record-producer/record-producer.js';
import type { ConnectorTurnLeaseSupervisorHandle } from '../connectors/connector-turn-lease-supervisor.js';
import { openTurnOrSkip, startConnectorLease } from '../connectors/open-connector-turn.js';
import { registerChatPrincipal } from '../connectors/chat-principals.js';

const reportRename = chatRenameReporter((line, data) => logger.warn(line, data));

/** Inputs whose live values identify one Claude turn. */
export interface ClaudeConnectorTurnContextOptions {
  /** Server-owned binding lifecycle and exact capability predicate. */
  readonly tools: ConnectorRuntimeTools;
  /** Reads the SDK id after first-turn canonical rekey. */
  readonly canonicalSessionId: () => string;
  /**
   * The id this turn was sent with, under which its level and outside-words note are kept
   * (`turn-levels.ts`). Carried to the SDK id as the binding opens (DOR-4587).
   */
  readonly sentSessionId?: string;
  /** Canonical registered agent path. */
  readonly agentPath: string;
  /** Working directory bound to the turn. */
  readonly cwd: string;
  readonly ownsCurrentTurn?: () => boolean;
}

/**
 * Lazily opens and resolves one Claude connector principal.
 *
 * A persistent Claude process may host many DorkOS turns. This object belongs
 * to exactly one turn and is read through the mutable `AgentSession` at tool
 * call time, so a warm MCP server can never retain the prior turn's authority.
 */
export class ClaudeConnectorTurnContext {
  private readonly controller = new AbortController();
  private toolTurn:
    { query: Query; retire(): void; read(): ReturnType<typeof readClaudeToolTurn> } | undefined;
  private opening: Promise<void> | undefined;
  private binding: OpenConnectorTurnResult | undefined;
  private revocation: Promise<void> | undefined;
  private supervisor: ConnectorTurnLeaseSupervisorHandle | undefined;
  private leaveShell: (() => void) | undefined;
  private active = true;

  constructor(private readonly options: ClaudeConnectorTurnContextOptions) {}

  /** Bind this message to the query that has started serving it. */
  prepareToolTurn(session: AgentSession, query: Query, settings: ClaudeToolLaunchSettings) {
    const ownsQuery = () =>
      this.active && session.connectorTurn === this && session.activeQuery === query;
    if (!ownsQuery()) return;
    if (this.toolTurn?.query !== query) {
      this.toolTurn?.retire();
      const lifetime = new AbortController();
      const queue = session.eventQueue;
      const current = () => ownsQuery() && session.eventQueue === queue && !lifetime.signal.aborted;
      this.toolTurn = {
        query,
        retire: () => lifetime.abort(),
        read: () => {
          const change = queryModeChange(query);
          if (change && change.kind !== 'applied') return undefined;
          const applied =
            change?.kind === 'applied'
              ? {
                  ...settings,
                  permissionMode: change.permissionMode,
                  sdkPermissionMode: change.sdkPermissionMode,
                  turnLevelMode: undefined,
                }
              : settings;
          return readClaudeToolTurn(
            session,
            applied,
            lifetime.signal,
            current,
            this.options.sentSessionId
          );
        },
      };
    }
    const publication = this.toolTurn;
    return (reason: RevokeConnectorTurnReason = 'turn_terminal') => {
      if (this.toolTurn !== publication) return;
      void this.revoke(this.cancelled ? 'turn_cancelled' : reason).catch((error: unknown) => {
        logger.warn('[ClaudeConnectorTurnContext] Producer retirement failed', { error });
      });
    };
  }

  /**
   * Offer this turn's own principal to a command in its shell (the agent-shell connector door,
   * DOR-5645) until the turn is revoked. The command gets exactly what this turn's MCP tools get:
   * {@link resolvePrincipal}, which opens the binding on first use and throws once retired.
   *
   * @param chatId - The chat's DorkOS id.
   * @param alsoAnswersTo - Whether the chat answers to another id (the SDK's, after a rekey).
   */
  offerToShell(chatId: string, alsoAnswersTo: (id: string) => boolean): void {
    this.leaveShell = registerChatPrincipal(chatId, {
      answersTo: (id) => id === chatId || alsoAnswersTo(id),
      resolve: () => this.resolvePrincipal(),
    });
  }

  /** Whether the broker's exact allowlist marks this as connector execution. */
  isConnectorCapabilityId(id: string): boolean {
    return this.options.tools.isConnectorCapabilityId(id);
  }

  /** Open and resolve the structural principal on the first connector call. */
  async resolvePrincipal(): Promise<ServerPrincipalProof> {
    this.assertCurrent();
    this.supervisor?.assertUsable();
    this.opening ??= this.openAndResolve();
    await this.opening;
    this.assertCurrent();
    const binding = this.binding;
    if (!binding) throw new Error('Runtime tools are unavailable for this Claude turn.');
    this.assertCurrent();
    const resolved = await this.options.tools.principals.resolve({
      bearer: binding.bearer,
      expectedRuntime: 'claude-code',
      expectedCanonicalCwd: this.options.cwd,
    });
    this.assertCurrent();
    this.supervisor?.assertUsable();
    if (resolved.status === 'refused') {
      await this.revoke('setup_failed');
      throw new Error('Runtime tools are unavailable for this Claude turn.');
    }
    return resolved.principal;
  }

  private assertCurrent(): void {
    if (!this.active || this.options.ownsCurrentTurn?.() === false)
      throw new Error('Claude runtime turn is retired.');
    this.controller.signal.throwIfAborted();
  }

  /** Cancel pending setup and revoke an already-open binding immediately. */
  cancel(): Promise<void> {
    return this.revoke('turn_cancelled');
  }

  /** Whether interruption cancelled this turn. */
  get cancelled(): boolean {
    return this.controller.signal.aborted;
  }

  /**
   * Revoke the binding once, if this turn ever opened one.
   *
   * @param reason - Terminal state observed by the runtime generator.
   */
  async revoke(reason: RevokeConnectorTurnReason): Promise<void> {
    this.active = false;
    this.leaveShell?.();
    this.toolTurn?.retire();
    this.toolTurn = undefined;
    this.supervisor?.stop();
    if (reason === 'turn_cancelled') this.controller.abort();
    await this.opening?.catch(() => undefined);
    await this.revokeBinding(reason);
  }

  private async openAndResolve(): Promise<void> {
    this.assertCurrent();
    const canonicalSessionId = this.options.canonicalSessionId();
    // The send gate reads this turn under the id the binding is fixed to (DOR-4587). The turn's
    // level and its outside-words note are kept under the id it was sent with, and the other
    // carries (the room runner's, the one-shot rekey) can run after this call or never reach
    // this id. Carry them here, so the gate reads THIS turn and never an older one.
    const sent = this.options.sentSessionId;
    if (sent !== undefined && sent !== canonicalSessionId) reportRename(sent, canonicalSessionId);
    const binding = await openTurnOrSkip(
      this.options.tools.principals,
      {
        runtime: 'claude-code',
        canonicalSessionId,
        agentPath: this.options.agentPath,
        canonicalCwd: this.options.cwd,
        signal: this.controller.signal,
      },
      {
        isCurrent: () => this.active && this.options.ownsCurrentTurn?.() !== false,
        readToolTurn: () => this.toolTurn?.read(),
      }
    );
    if (!binding) return;
    this.binding = binding;
    if (this.controller.signal.aborted) {
      await this.revokeBinding('turn_cancelled');
      throw this.controller.signal.reason;
    }

    this.assertCurrent();
    const resolved = await this.options.tools.principals.resolve({
      bearer: binding.bearer,
      expectedRuntime: 'claude-code',
      expectedCanonicalCwd: this.options.cwd,
    });
    if (resolved.status === 'refused') {
      await this.revokeBinding('setup_failed');
      throw new Error('Connector tools are unavailable for this Claude turn.');
    }
    this.assertCurrent();
    this.supervisor = startConnectorLease(this.options.tools, binding, {
      runtime: 'claude-code',
      signal: this.controller.signal,
      onLost: (loss) => logger.warn('[ClaudeCodeRuntime] Connections lease lost', loss),
    });
  }

  private async revokeBinding(reason: RevokeConnectorTurnReason): Promise<void> {
    if (!this.binding) return;
    this.revocation ??= this.options.tools.principals.revoke(this.binding.bindingId, reason);
    await this.revocation;
  }
}

/**
 * The connector context for one Claude turn, or none when the runtime has no connector tools or the
 * turn acts as no registered agent. It reads the SDK id at the first connector call and carries the
 * turn's record from the id the turn was sent with (DOR-4587).
 *
 * @param tools - The runtime's connector tools, when wired.
 * @param agent - The registered agent the turn acts as, when there is one.
 * @param turn - The session, the id the turn was sent with, and its working directory.
 */
export function claudeConnectorTurn(
  tools: ConnectorRuntimeTools | undefined,
  agent: { readonly agentPath: string } | undefined,
  turn: {
    readonly session: Pick<AgentSession, 'connectorTurn'> & {
      readonly sdkSessionId?: string | null;
    };
    readonly sessionId: string;
    readonly cwd: string;
  }
): ClaudeConnectorTurnContext | undefined {
  const { session } = turn;
  void session.connectorTurn?.revoke('turn_terminal').catch((error: unknown) => {
    logger.warn('[ClaudeConnectorTurnContext] Previous turn retirement failed', { error });
  });
  if (!tools || !agent) {
    session.connectorTurn = undefined;
    return undefined;
  }
  const context: ClaudeConnectorTurnContext = new ClaudeConnectorTurnContext({
    tools,
    canonicalSessionId: () => turn.session.sdkSessionId || turn.sessionId,
    sentSessionId: turn.sessionId,
    agentPath: agent.agentPath,
    cwd: turn.cwd,
    ownsCurrentTurn: () => session.connectorTurn === context,
  });
  session.connectorTurn = context;
  context.offerToShell(turn.sessionId, (id) => id === turn.session.sdkSessionId);
  return context;
}

/**
 * The registered agent a session's connector tools act for, when this
 * runtime has the connector boundary at all (DOR-2685).
 *
 * One answer for the per-turn connector context in {@link sendMessage} and
 * for whether the in-session server lists the connector tools, so the two
 * cannot disagree, and a stage that warms a process builds the same list as
 * the turn after it.
 *
 * @param tools - The runtime's connector tools, when wired.
 * @param agents - The runtime's registered agent reader.
 * @param cwdKey - The folder the turn or stage runs in
 * @param turnAgent - The agent a turn is dispatched as, when it names one
 * @returns The agent's home and its registry entry, or `undefined`
 */
export function claudeConnectorAgentFor(
  tools: ConnectorRuntimeTools | undefined,
  agents: AgentRegistryPort | null,
  cwdKey: string,
  turnAgent?: string
):
  | { agentPath: string; meshAgent: NonNullable<ReturnType<AgentRegistryPort['getByPath']>> }
  | undefined {
  if (!tools) return undefined;
  const agentPath = homeOf(runtimeFacts().home(cwdKey, turnAgent));
  const meshAgent = agentPath ? agents?.getByPath(agentPath) : undefined;
  return agentPath && meshAgent ? { agentPath, meshAgent } : undefined;
}
