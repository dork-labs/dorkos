import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';
import { roomTimeline } from '../../../connector-mcp/__tests__/room-timeline.fixture.js';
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

// Two full room turns through a live listener: 3-5s on every CI run, too close to the 5s default.
it('posts one addressed OpenCode room reply and keeps an unaddressed turn private', async () => {
  const fixture = await toolTurnFixture('home');
  const { client, emit } = fixture.sidecar;
  await roomTimeline(
    fixture,
    (tools) => fixture.runtime.setConnectorRuntimeTools(tools),
    async (text, reply) => {
      const prior = client.mcp.add.mock.calls.length;
      const prompts = client.session.promptAsync.mock.calls.length;
      await vi.waitFor(
        () => expect(client.session.promptAsync.mock.calls.length).toBe(prompts + 1),
        { timeout: 5000 }
      );
      try {
        const additions = client.mcp.add.mock.calls
          .slice(prior)
          .filter(([request]) => request.body.name === DORKOS_MCP_SERVER_NAME);
        expect(additions.length).toBe(1);
        const { config } = entrySchema.parse(additions[0]![0].body);

        const native = await fixture.nativeId();
        const messageID = 'msg_room_' + prompts;
        emit(messageUpdated(assistantMessage(native, { id: messageID })));
        emit(partUpdated(textPart(native, 'part_' + messageID, text, { messageID })));
        await reply(config.url, config.headers);
        emit(messageUpdated(assistantMessage(native, { id: messageID, completed: true })));
      } finally {
        await fixture.finish();
      }
    }
  );
}, 20_000);
