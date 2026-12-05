/** The ordinary person SSE connection observes late native discovery without another project read. */
import assert from 'node:assert/strict';
import type { Session } from '@dorkos/shared/types';

/** Connect without touching a runtime and retain the stream until its exact native row arrives. */
export async function openSessionListEvents(origin: string, client: string, signal: AbortSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('Native discovery event deadline')),
    // Match the restart fixture's existing native-operation horizon.
    150_000
  );
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(origin + '/api/events', {
      headers: { Accept: 'text/event-stream', 'X-Client-Id': client },
      signal: AbortSignal.any([signal, controller.signal]),
    });
    assert.equal(response.status, 200);
    assert.ok(response.body);
    reader = response.body.getReader();
    const input = reader;
    const decoder = new TextDecoder();
    let pending = '';
    let bytes = 0;
    async function next(): Promise<{ type: string; payload: unknown }> {
      while (true) {
        const boundary = pending.indexOf('\n\n');
        if (boundary >= 0) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          const data = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          const event = JSON.parse(data);
          assert.equal(typeof event.type, 'string');
          return event;
        }
        const chunk = await input.read();
        assert.equal(chunk.done, false, 'Native discovery SSE ended before the expected row.');
        bytes += chunk.value?.length ?? 0;
        assert.ok(bytes <= 1_048_576, 'Native discovery SSE exceeded its fixture bound.');
        pending += decoder.decode(chunk.value, { stream: true });
        pending = pending.replace(/\r\n/g, '\n');
      }
    }
    const connected = await next();
    assert.equal(connected.type, 'connected');
    assert.ok(connected.payload && typeof connected.payload === 'object');
    return {
      async expectChat(id: string, project: string) {
        while (true) {
          const event = await next();
          if (event.type !== 'session_upserted') continue;
          assert.ok(event.payload && typeof event.payload === 'object');
          const session = (event.payload as { session?: Session }).session;
          assert.ok(session);
          if (session.runtime !== 'opencode' || session.cwd !== project) continue;
          assert.equal(session.id, id);
          return session;
        }
      },
      async close() {
        clearTimeout(timeout);
        try {
          await input.cancel();
        } finally {
          controller.abort();
        }
      },
    };
  } catch (error) {
    clearTimeout(timeout);
    controller.abort();
    await reader?.cancel().catch(() => undefined);
    throw error;
  }
}
