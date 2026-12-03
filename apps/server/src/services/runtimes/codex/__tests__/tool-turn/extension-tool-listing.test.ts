import path from 'node:path';
import type { StreamEvent } from '@dorkos/shared/types';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';
import { extensionListingFixture } from '../../../connector-mcp/__tests__/extension-listing.fixture.js';
import { toolTurnFixture } from './fixture.js';

const entrySchema = z.object({ url: z.string(), http_headers: z.record(z.string(), z.string()) });
const serversSchema = z.object({ mcp_servers: z.record(z.string(), z.unknown()) });

it('keeps Codex built-in tools and lists an accepted extension until unregistration', async () => {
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
    runtime: 'codex',
    sessionId: 's1',
    agentId: agent.id,
    noteListed: (bearer) => fixture.h.threadKeys.noteToolsListed(bearer),
  });
  try {
    Object.assign(fixture.h.tools!, listing.tools);
    fixture.runtime.ensureSession('s1', {
      cwd: fixture.desk,
      permissionMode: 'default',
      model: 'fixed-model',
    });
    await listing.verify(() =>
      listing.withRun(async () => {
        const outcome: { result?: PromiseSettledResult<string[]> } = {};
        fixture.server.nextTurn(async (ctx) => {
          try {
            const loaded = ctx.server.loaded.get(ctx.turn.threadId);
            const { mcp_servers: servers } = serversSchema.parse(loaded?.loadParams.config);
            const entry = entrySchema.parse(servers[DORKOS_MCP_SERVER_NAME]);
            outcome.result = {
              status: 'fulfilled',
              value: await listing.list(entry.url, entry.http_headers),
            };
            ctx.agentMessage('Listed tools.');
          } catch (reason) {
            outcome.result = { status: 'rejected', reason };
          } finally {
            ctx.complete();
          }
        });
        const events: StreamEvent[] = [];
        for await (const event of fixture.runtime.sendMessage('s1', 'List fixture tools.', {
          cwd: fixture.desk,
          forAgent: fixture.home,
        }))
          events.push(event);
        expect(events.filter(({ type }) => type === 'error')).toEqual([]);
        expect(events.filter(({ type }) => type === 'done')).toHaveLength(1);
        const { result } = outcome;
        if (!result) throw new Error('The scripted Codex turn did not read the list');
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      })
    );
    expect(fixture.opens).toHaveBeenCalledTimes(3);
  } finally {
    await listing.dispose();
  }
});
