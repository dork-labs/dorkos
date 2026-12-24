/**
 * The test runtime's connector probes (`DORKOS_TEST_RUNTIME` only): a fixed,
 * log-only Doc workflow and the two connector tool calls `test-control` hands
 * the browser tests. Split out of `capabilities.ts`, which wires it.
 *
 * @module startup/steps/test-runtime/connector-probes
 */
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { connectorRuntimeHeaders } from '../../../services/runtimes/connector-tools.js';
import { isConnectorRuntimeCapabilityId } from '../../../services/connectors/runtime-capability-scope.js';
import type { ConnectorRuntimeMcpListener } from '../../../services/runtimes/connector-mcp/index.js';
import { createDocFrameSdkProbe } from '../../../services/runtimes/test-mode/doc-frame/doc-frame-sdk-probe.js';
import { configureDocFrameSdkProbe } from '../../../services/runtimes/test-mode/doc-frame/doc-frame-sdk-scenario.js';
import type {
  ConnectorRuntimeRequestProbe,
  ConnectorRuntimeExecutionProbe,
  TestControlDeps,
} from '../../../routes/test-control.js';
import type { agentScopedPrincipals } from '../../agent-tool-reach/agent-scoped-principals.js';
import type { WireConnectorEventsAndApprovalsResult } from '../connector-events-approvals.js';
import type { WireConnectorServicesResult } from '../connector-services.js';

/** What {@link wireTestRuntimeProbes} reads from the capability step. */
export interface TestRuntimeProbeInput {
  principals: NonNullable<WireConnectorServicesResult['connectorRuntimePrincipals']>;
  scopedPrincipals: ReturnType<typeof agentScopedPrincipals>;
  listener: ConnectorRuntimeMcpListener;
  channels: WireConnectorEventsAndApprovalsResult['docChannelHttp']['channels'];
  testControl: TestControlDeps | undefined;
}

/**
 * Arm the test runtime's Doc workflow probe and hand `test-control` the
 * connector request and read probes. Each probe opens a turn binding, calls
 * the listener as Claude Code would, and revokes the binding after.
 *
 * @param wiring - The principals, the running listener, the doc channels and
 *   the test-control deps.
 */
export function wireTestRuntimeProbes(wiring: TestRuntimeProbeInput): void {
  const { principals, scopedPrincipals, listener, channels, testControl } = wiring;
  // Same original boot service and managed-turn lifecycle as the connector probes below.
  // Fixed log-only Doc workflow: no model call, arbitrary tool dispatch or extra authority policy.
  configureDocFrameSdkProbe(
    createDocFrameSdkProbe({
      enabled: true,
      tools: {
        principals: scopedPrincipals,
        listenerUrl: listener.url,
        agentToolsUrl: listener.agentUrl,
        isConnectorCapabilityId: isConnectorRuntimeCapabilityId,
      },
      channels,
      bindProbeSession: async (sessionId, agentPath) => {
        await runtimeRegistry.persistSessionRuntime(
          sessionId,
          'claude-code',
          { kind: 'test-harness' },
          agentPath
        );
      },
    })
  );
  const callRuntimeConnectorTool = async (input: {
    readonly sessionId: string;
    readonly agentPath: string;
    readonly signal: AbortSignal;
    readonly name: 'connectors.request_connection' | 'connectors.execute_read';
    readonly arguments: Record<string, unknown>;
  }) => {
    await runtimeRegistry.persistSessionRuntime(
      input.sessionId,
      'claude-code',
      { kind: 'test-harness' },
      input.agentPath
    );
    let ownsBinding = true;
    const binding = await principals.openTurn(
      {
        runtime: 'claude-code',
        canonicalSessionId: input.sessionId,
        agentPath: input.agentPath,
        canonicalCwd: input.agentPath,
        signal: input.signal,
      },
      { isCurrent: () => ownsBinding && !input.signal.aborted }
    );
    const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    ]);
    const client = new Client(
      { name: 'dorkos-e2e-connector-request', version: '1.0.0' },
      { capabilities: {} }
    );
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(listener.url), {
          requestInit: {
            headers: connectorRuntimeHeaders({
              bearer: binding.bearer,
              runtime: 'claude-code',
              canonicalCwd: input.agentPath,
            }),
          },
        })
      );
      return await client.callTool(
        {
          name: input.name,
          arguments: input.arguments,
        },
        undefined,
        { signal: input.signal, timeout: 120_000 }
      );
    } finally {
      ownsBinding = false;
      await client.close().catch(() => {});
      await principals.revoke(binding.bindingId, 'turn_terminal');
    }
  };
  const runtimeRequestProbe: ConnectorRuntimeRequestProbe = (input) =>
    callRuntimeConnectorTool({
      ...input,
      name: 'connectors.request_connection',
      arguments: { ...input.request },
    });
  const runtimeExecutionProbe: ConnectorRuntimeExecutionProbe = (input) =>
    callRuntimeConnectorTool({
      ...input,
      name: 'connectors.execute_read',
      arguments: { ...input.target },
    });
  if (testControl) {
    testControl.connectorRequestProbe = () => runtimeRequestProbe;
    testControl.connectorExecutionProbe = () => runtimeExecutionProbe;
  }
}
