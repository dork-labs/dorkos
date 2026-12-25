import { readFile } from 'node:fs/promises';
import type { Db } from '@dorkos/db';
import { ExtensionManifestSchema } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import { noopLogger } from '@dorkos/shared/logger';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, vi } from 'vitest';
import {
  ensureInSessionAgentIdentity,
  getAgentIdentityService,
} from '../../../core/agent-identity/index.js';
import type { ConnectorRuntimePrincipalPort } from '../../../core/connections-lease/index.js';
import { composeDorkOsCapabilityRegistry } from '../../../core/self-description/dorkos-registry.js';
import { installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { createRunBindings } from '../../../runs/run-bindings.js';
import { agentToolsServer } from '../../../../startup/agent-tool-reach/agent-tools-port.js';
import { loopbackHiddenToolNames } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import { resolveToolVisibilityFor } from '../../../core/capabilities/catalog/tool-visibility.js';
import { AgentIdentitySnapshotPrincipalPort } from '../agent-identity-snapshots.js';
import { agentRuntimeCallerFacts } from '../agent-runtime-server.js';
import { startConnectorRuntimeMcpListener } from '../listener.js';

interface ListingFixtureOptions {
  db: Db;
  service: ConnectorRuntimePrincipalPort;
  runtime: 'codex' | 'opencode';
  sessionId: string;
  agentId: string;
  noteListed?: (bearer: string) => void;
}

/** Serve the live fixture registry over the same run-linked list handler used at boot. */
export async function extensionListingFixture(options: ListingFixtureOptions) {
  const { db, service, runtime, sessionId, agentId, noteListed } = options;
  const registry = composeDorkOsCapabilityRegistry({ logger: noopLogger });
  const store = installRunRecord(db, {
    epoch: '01HZY8X3K7Q4M2N6P9R5T1V0WC',
    ownerHolds: () => true,
  });
  const bindings = createRunBindings(db, store);
  const principals = new AgentIdentitySnapshotPrincipalPort({
    principals: service,
    snapshotIdentity: ensureInSessionAgentIdentity,
    identityWasRevoked: async (agentPath) =>
      (await getAgentIdentityService()?.describeAgent(agentPath))?.inactive === 'revoked',
    reportBound: (fact) => {
      if (!bindings.link(fact)) throw new Error('The fixture did not link to its active run');
    },
  });
  const runtimeHidden = new Set(loopbackHiddenToolNames(runtime));
  const listener = await startConnectorRuntimeMcpListener({
    principals,
    port: 0,
    onAgentToolsListed: noteListed,
    serverFactory: () => null,
    agentServerFactory: async (principal) => {
      const identity = await principals.identityFor(principal);
      if (!identity) return null;
      const visibility = await resolveToolVisibilityFor(
        identity.agentPath,
        { inactive: Boolean(identity.inactive) },
        agentRuntimeCallerFacts(principal, identity)
      );
      return agentToolsServer(
        { db, registry },
        principal,
        identity,
        new Set([...visibility.hiddenToolNames, ...runtimeHidden]),
        runtimeHidden
      );
    },
  }).catch((error: unknown) => {
    uninstallRunRecord();
    throw error;
  });
  const tools: ConnectorRuntimeTools = {
    principals,
    listenerUrl: listener.url,
    agentToolsUrl: listener.agentUrl,
    isConnectorCapabilityId: () => false,
  };

  return {
    tools,
    async withRun<T>(act: () => Promise<T>): Promise<T> {
      const run = store.create({
        chatKey: sessionId,
        status: 'running',
        openedBy: 'caller',
        origin: null,
        agentId,
        runtime,
      });
      try {
        return await act();
      } finally {
        store.move(run, 'ended', { ending: 'completed', endedAt: store.stamp() });
      }
    },
    async list(url: string, headers: Record<string, string>): Promise<string[]> {
      if (url !== listener.agentUrl) throw new Error('Missing the fixture agent tools URL');
      const client = new Client({ name: 'fixture-extension-listing', version: '1' });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
        );
        const { tools: entries } = await client.listTools();
        return entries.map(({ name }) => name).sort();
      } finally {
        await client.close();
      }
    },
    async verify(listOnNextTurn: () => Promise<string[]>): Promise<void> {
      const manifest = ExtensionManifestSchema.parse(
        JSON.parse(
          await readFile(
            new URL(
              '../../../extensions/__fixtures__/agent-tools-ext/extension.json',
              import.meta.url
            ),
            'utf8'
          )
        )
      );
      const echo = checkDeclaredTools(manifest).find(({ name }) => name === 'echo');
      if (!echo?.ok) throw new Error('Expected an accepted fixture echo tool');
      const invoke = vi.fn(async () => {
        throw new Error('This fixture lists tools without invoking them');
      });
      const before = await listOnNextTurn();
      const extensionTool = 'ext_agent_tools_ext__echo';
      expect(before).toEqual(expect.arrayContaining(['list_capabilities', 'memory_write']));
      expect(before).not.toContain(extensionTool);
      const contribution = registry.contribute({
        owner: manifest.id,
        displayName: manifest.name,
        tools: [{ ...echo, invoke }],
      });
      if (!contribution.ok) throw new Error(contribution.reason);
      try {
        expect(await listOnNextTurn()).toEqual([...before, extensionTool].sort());
      } finally {
        contribution.remove();
      }
      expect(await listOnNextTurn()).toEqual(before);
      expect(invoke).not.toHaveBeenCalled();
    },
    async dispose(): Promise<void> {
      try {
        await listener.close();
      } finally {
        uninstallRunRecord();
      }
    },
  };
}
