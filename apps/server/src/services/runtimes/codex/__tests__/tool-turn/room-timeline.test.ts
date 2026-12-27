import { it } from 'vitest';
import { z } from 'zod';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';
import { roomTimeline } from '../../../connector-mcp/__tests__/room-timeline.fixture.js';
import { toolTurnFixture } from './fixture.js';

const entrySchema = z.object({ url: z.string(), http_headers: z.record(z.string(), z.string()) });
const serversSchema = z.object({ mcp_servers: z.record(z.string(), z.unknown()) });

// Two full room turns through a live listener: 3-5s on every CI run, too close to the 5s default.
it('posts one addressed Codex room reply and keeps an unaddressed turn private', async () => {
  const fixture = await toolTurnFixture();
  await roomTimeline(
    fixture,
    (tools) => Object.assign(fixture.h.tools!, tools),
    (text, reply) =>
      new Promise<void>((resolve, reject) => {
        fixture.server.nextTurn(async (ctx) => {
          try {
            const loaded = ctx.server.loaded.get(ctx.turn.threadId);
            const { mcp_servers: servers } = serversSchema.parse(loaded?.loadParams.config);
            const entry = entrySchema.parse(servers[DORKOS_MCP_SERVER_NAME]);
            ctx.agentMessage(text);
            await reply(entry.url, entry.http_headers);
            resolve();
          } catch (error) {
            reject(error);
          } finally {
            ctx.complete();
          }
        });
      }),
    (bearer) => fixture.h.threadKeys.noteToolsListed(bearer)
  );
}, 20_000);
