import { expect } from 'vitest';
import { z } from 'zod';
import { AccountsAccessContext } from '../../shared/accounts-access-context.js';
import { OPENCODE_OWN_PLAN } from '../../opencode/credits-sidecar.js';
import { OpenCodeContextWindows } from '../../opencode/providers/context-windows.js';
import { dispatchOpenCodePrompt } from '../../opencode/tool-turn/prompt.js';
import { scriptedSidecar } from '../../opencode/__tests__/tool-turn/sidecar.js';
import { OpenCodeMcpManager } from '../../opencode/mcp/mcp-manager.js';
import type { NativeToolsWitness } from './native-tools-witness.fixture.js';

const httpEntrySchema = z.object({
  url: z.string(),
  headers: z.record(z.string(), z.string()),
});

/** Read the actual OpenCode MCP registration at the scripted SDK edge. */
export async function openCodeEntry(
  fixture: NativeToolsWitness
): Promise<{ url: string; headers: Record<string, string>; prompt: string }> {
  const sidecar = scriptedSidecar(fixture.home);
  const manager = new OpenCodeMcpManager({
    peekClient: () => sidecar.sdk,
    getClient: async () => sidecar.sdk,
  });
  manager.setMeshCore(fixture.mesh);
  try {
    const result = await manager.ensureManaged(sidecar.sdk, fixture.home, fixture.injection);
    expect(result.dorkosApplied).toBe(true);
    const added = sidecar.client.mcp.add.mock.calls.find(([call]) => call.body.name === 'dorkos');
    const config = z.object({ config: httpEntrySchema }).parse(added?.[0].body).config;
    const { data: session } = await sidecar.client.session.create();
    await dispatchOpenCodePrompt(
      {
        sessionId: fixture.chatId,
        content: 'Check a fixture delivery.',
        cwd: fixture.home,
        forAgent: undefined,
        settings: { permissionMode: 'default' },
        opts: undefined,
      },
      {
        client: sidecar.sdk,
        ocSessionId: session.id,
        managed: result,
        offeredAgentTools: fixture.injection.offeredAgentTools,
        plan: OPENCODE_OWN_PLAN,
        publishToolTurn: () => {},
      },
      {
        directoryByOcId: new Map([[session.id, fixture.home]]),
        contextWindows: new OpenCodeContextWindows(),
        accountsAccess: new AccountsAccessContext(),
        getMeshCore: () => fixture.mesh,
        getConnectorRuntimeTools: () => undefined,
      }
    );
    const sent: unknown[] | undefined = sidecar.client.session.promptAsync.mock.calls.at(-1);
    const prompt = z.object({ body: z.object({ system: z.string() }) }).parse(sent?.[0])
      .body.system;
    return { ...config, prompt };
  } finally {
    sidecar.end();
  }
}
