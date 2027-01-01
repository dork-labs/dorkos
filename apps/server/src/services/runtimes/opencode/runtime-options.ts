import type { OpenCodeClientProvider, OpenCodeSessionMapStore } from './sessions/session-mapper.js';
import type {
  ConnectorRuntime,
  OpenConnectorTurnResult,
} from '../../core/connections-lease/index.js';
import type { ConnectorTurnLeaseSupervisorHandle } from '../connectors/connector-turn-lease-supervisor.js';
import type { OpenCodeToolTurnContext } from './tool-turn/context.js';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { OpenCodeSubagentState } from './events/subagent-mapper.js';
import type { SessionAttachmentStore } from '../../session/attachments/index.js';
import type { SetupObserver } from '../shared/policy/own-folder.js';

/** One in-flight turn, identity-matched on teardown. */
export interface ActiveTurn {
  ocSessionId: string;
  cwd: string;
  controller: AbortController;
  abortNative?: (signal: AbortSignal) => Promise<boolean>;
  phase: 'waiting' | 'setup' | 'running';
  connectorBinding?: OpenConnectorTurnResult;
  connectorSupervisor?: ConnectorTurnLeaseSupervisorHandle;
  connectorRevocation?: Promise<void>;
  toolTurn?: OpenCodeToolTurnContext;
}

/** Constructor dependencies for the OpenCode runtime (composition root). */
export interface OpenCodeRuntimeOptions {
  /**
   * Sidecar client source — the `openCodeServerManager` singleton in
   * production, a mock in tests (the `opencode` binary is never required).
   */
  provider: OpenCodeClientProvider;
  /** Observe the registered home's setup through one turn. An expired owner has no mode. */
  watchSetup?: SetupObserver;
  /** Observe a live helper's results under the turn that launched it. */
  helperTools?: (
    sessionId: string,
    turn?: Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>
  ) => NonNullable<OpenCodeSubagentState['onHelperTool']>;
  /** Distinct instance identity; existing host runtime remains opencode. */
  runtimeId?: ConnectorRuntime;
  /** Instance-local inference choice; defaults to the host choice. */
  runsOnCredits?: () => boolean;
  /** Directory used for model discovery; defaults to the host default. */
  modelDirectory?: string;
  /**
   * Durable sessionId <-> OpenCode-session-id store (`OpenCodeSessionMap`
   * over the shared Drizzle handle in production). Keeps DorkOS-facing ids
   * stable across server restarts (DOR-251); tests that don't exercise
   * persistence may omit it.
   */
  sessionMap?: OpenCodeSessionMapStore;
  /**
   * Where images this runtime's turns produce are stored (the local store over
   * the resolved data directory in production). Omitted, the runtime declares
   * `mediaOutput: 'none'` and says so per image rather than dropping one
   * quietly — see {@link OpenCodeRuntime.getCapabilities}.
   */
  attachments?: SessionAttachmentStore;
}
