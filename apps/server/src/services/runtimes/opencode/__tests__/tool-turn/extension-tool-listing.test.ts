import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';
import { extensionListingFixture } from '../../../connector-mcp/__tests__/extension-listing.fixture.js';
import {
  assistantMessage,
  messageUpdated,
  partUpdated,
  textPart,
} from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

const entrySchema = z.object({
  config: z.object({
    type: z.literal('remote'),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
  }),
});

it('keeps OpenCode built-in tools and lists an accepted extension until unregistration', async () => {
  const fixture = await toolTurnFixture();
  const agent = fixture.mesh.getByPath(fixture.home);
  onTestFinished(async () => {
    try {
      await fixture.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  if (!agent) throw new Error('Missing registered fixture agent');
  vi.stubEnv('HOME', fixture.home);
  vi.stubEnv('USERPROFILE', fixture.home);
  vi.stubEnv('DORK_HOME', path.join(fixture.home, 'test-config'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  const listing = await extensionListingFixture({
    db: fixture.db,
    service: fixture.service,
    runtime: 'opencode',
    sessionId: 's1',
    agentId: agent.id,
  });
  try {
    fixture.runtime.setConnectorRuntimeTools(listing.tools);
    fixture.runtime.ensureSession('s1', { cwd: fixture.desk, permissionMode: 'default' });
    await listing.verify(() =>
      listing.withRun(async () => {
        const registeredBefore = fixture.sidecar.client.mcp.add.mock.calls.length;
        const turn = await fixture.start();
        let names: string[];
        try {
          const additions = fixture.sidecar.client.mcp.add.mock.calls
            .slice(registeredBefore)
            .filter(([request]) => request.body.name === DORKOS_MCP_SERVER_NAME);
          expect(additions).toHaveLength(1);
          const [request] = additions[0]!;
          expect(request).toMatchObject({ query: { directory: fixture.desk } });
          const { config } = entrySchema.parse(request.body);
          names = await listing.list(config.url, config.headers);
        } finally {
          const nativeId = await fixture.nativeId();
          const messageID = `msg_extension_list_${registeredBefore}`;
          fixture.sidecar.emit(messageUpdated(assistantMessage(nativeId, { id: messageID })));
          fixture.sidecar.emit(
            partUpdated(textPart(nativeId, `part_${messageID}`, 'Listed tools.', { messageID }))
          );
          await fixture.finish();
          await turn.finished;
        }
        expect(turn.events.filter(({ type }) => type === 'error')).toEqual([]);
        expect(turn.events.filter(({ type }) => type === 'done')).toHaveLength(1);
        return names;
      })
    );
    expect(fixture.opens).toHaveBeenCalledTimes(3);
  } finally {
    await listing.dispose();
  }
});
