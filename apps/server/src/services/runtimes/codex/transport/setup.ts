import { logger } from '../../../../lib/logger.js';
import type { SessionAttachmentStore } from '../../../session/attachments/index.js';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import type { SetupObserver } from '../../shared/policy/own-folder.js';
import type { CodexModelCatalog } from '../model-catalog.js';
import type { CodexThreadMap } from '../thread-map.js';
import {
  createCodexTransport,
  type AppServerTransportOptions,
  type CodexTransport,
  type CodexTransportKind,
} from './index.js';

/** Constructor dependencies for {@link CodexRuntime} (composition root). */
export interface CodexExecutionOptions {
  /** Durable sessionId ↔ threadId binding (backed by the `codex_threads` table). */
  threadMap: CodexThreadMap;
  /** Observe eligible turns at their registered Home. */
  watchSetup?: SetupObserver;
  /**
   * How this runtime finds its `codex` binary. Defaults to the shared ladder
   * ({@link resolveCodexBinaryPath}: configured `binaryPath` → SDK-vendored →
   * provisioned → `PATH`), which is the SAME resolution the dependency check
   * reports on, so the status card and the turn can never disagree. Injectable
   * for tests; production passes nothing.
   */
  resolveBinary?: () => Promise<string | null>;
  /** Account-aware model catalog; injectable so runtime tests never spawn app-server. */
  modelCatalog?: Pick<CodexModelCatalog, 'getSupportedModels'>;
  /**
   * Fallback working directory for a turn that arrives with no cwd from any
   * source (send opts, registry, persisted binding) — mirrors the Claude
   * adapter's default. Guarantees every bound thread persists a real cwd, so
   * a `codex_threads` row can never be minted cwd-less (DOR-202). Defaults to
   * the server's resolved workspace root.
   */
  defaultCwd?: string;
  /**
   * Where images this runtime's turns produce are stored (the local store over
   * the resolved data directory in production). Omitted, the runtime declares
   * `mediaOutput: 'none'` and says so per image rather than dropping one
   * quietly — see {@link CodexRuntime.getCapabilities}.
   */
  attachments?: SessionAttachmentStore;
  /**
   * How this runtime talks to Codex (`runtimes.codex.transport`, already
   * resolved — `resolveCodexTransport`), or a ready transport (tests). Fixed
   * for the runtime's life: capabilities are cached by clients, so a change
   * takes effect at the next server start. Required, so no caller can fall
   * back to a transport the product does not default to.
   */
  transport: CodexTransportKind | CodexTransport;
}

/** Keep both setup observations best-effort, independent of sending and ending the turn. */
export async function beginSetupWatch(watch: SetupObserver, ...args: Parameters<SetupObserver>) {
  const unavailable = (): undefined => {
    logger.warn('[CodexRuntime] Setup observation unavailable', { sessionId: args[0] });
  };
  const finish = await watch(...args).catch(unavailable);
  return finish && (() => finish().catch(unavailable));
}

/** Bind the chosen transport to the live connector and credits ports. */
export function buildTransport(
  {
    transport,
    creditsRelay,
  }: CodexExecutionOptions & Pick<AppServerTransportOptions, 'creditsRelay'>,
  connectorTools: () => ConnectorRuntimeTools | undefined
): CodexTransport {
  if (typeof transport !== 'string') return transport;
  return createCodexTransport(transport, {
    connectorTools,
    ...(creditsRelay ? { creditsRelay } : {}),
  });
}
