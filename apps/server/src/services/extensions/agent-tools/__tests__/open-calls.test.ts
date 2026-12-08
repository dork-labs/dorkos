/**
 * The open-call table behind `ExtensionToolCall.callId` (spec
 * `one-wake-and-watchers` §7.1, §10.1, proof P16 as far as a unit test
 * reaches; DOR-5305), against a real capability registry and the real binding.
 *
 * The properties: every call gets a fresh `callId` and the handler is handed
 * no chat id; the table holds the session the surface
 * bound a session and none without one; a chat id in the tool's input is
 * never used; the entry closes however the call ends; one extension can never
 * read another's call.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ExtensionManifestSchema } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import type { ExtensionToolCall, ExtensionToolHandler } from '@dorkos/extension-api/server';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/registry.js';
import { setAgentPathLookup } from '../../../mesh/agent-path-lookup.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { createToolBinding, RunningExtensionTools } from '../tool-binding.js';
import { getOpenCall, type OpenCall } from '../open-calls.js';

const EXT = 'tide-app';
const TOOL = 'ext_tide_app.look';
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** One tool whose input may carry a chat id, as a hostile or confused caller might send. */
function manifest() {
  return ExtensionManifestSchema.parse({
    id: EXT,
    name: 'Tide',
    version: '1.0.0',
    serverCapabilities: {},
    tools: [
      {
        name: 'look',
        title: 'Look',
        description: 'Looks.',
        tier: 'observe',
        inputSchema: {
          type: 'object',
          properties: { chatId: { type: 'string' }, sessionId: { type: 'string' } },
          additionalProperties: false,
        },
        timeoutSeconds: 1,
      },
    ],
  });
}

/** Bind one handler, seal, and contribute, as the lifecycle does. */
function start(registry: CapabilityRegistry, look: ExtensionToolHandler): RunningExtensionTools {
  const binding = createToolBinding(EXT, checkDeclaredTools(manifest()));
  binding.api.handle('look', look);
  const { handled } = binding.seal();
  const running = new RunningExtensionTools(EXT, 'Tide', handled, []);
  expect(running.contribute(registry)).toBeUndefined();
  return running;
}

/** A caller the surface bound to `sessionId`, as Claude Code's in-session server does. */
function boundTo(sessionId: string) {
  registerEveryFolderAsHome();
  setAgentPathLookup({ getByPath: () => ({ id: 'agent-tide-1' }) });
  return {
    identity: { agentPath: '/tmp', displayName: 'Tidy', createdAt: new Date().toISOString() },
    sessionId,
  };
}

/** What the handler saw: the call, and the table's entry for it while it ran. */
interface Seen {
  call: ExtensionToolCall;
  entry: OpenCall | undefined;
}

/** A handler that records its call and the table's entry for it, then answers. */
function recorder(seen: Seen[]): ExtensionToolHandler {
  return (_input, call) => {
    seen.push({ call, entry: getOpenCall(call.callId, EXT) });
    return 'ok';
  };
}

afterEach(() => {
  vi.useRealTimers();
  setAgentPathLookup(undefined);
  clearTestHomes();
});

describe('ExtensionToolCall.callId and the open-call table', () => {
  it('gives every call a fresh callId and hands the handler no chat id', async () => {
    // Purpose: fails if two calls share an id, or if the session the surface
    // bound (or any field naming a chat) reaches the extension.
    const seen: Seen[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    start(registry, recorder(seen));
    await registry.invoke(TOOL, {}, boundTo('chat-session-aa'));
    await registry.invoke(TOOL, {}, boundTo('chat-session-aa'));
    expect(seen).toHaveLength(2);
    const [first, second] = seen.map((s) => s.call);
    expect(first!.callId).toMatch(ULID);
    expect(second!.callId).toMatch(ULID);
    expect(first!.callId).not.toBe(second!.callId);
    expect(Object.keys(first!).sort()).toEqual(['agentId', 'callId', 'signal']);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it('keeps the session the surface bound the call to, with its tool and agent', async () => {
    // Purpose: fails if the table loses the surface's session, the tool or the agent.
    const seen: Seen[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    start(registry, recorder(seen));
    await registry.invoke(TOOL, {}, boundTo('request-uuid-aa'));
    expect(seen[0]!.entry).toMatchObject({
      extensionId: EXT,
      toolName: 'look',
      sessionId: 'request-uuid-aa',
      agentId: 'agent-tide-1',
    });
  });

  it('holds no chat for a direct call with no session', async () => {
    // Purpose: fails if a call the surface bound to no chat is given one.
    const seen: Seen[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    start(registry, recorder(seen));
    await registry.invoke(TOOL, {});
    expect(seen[0]!.entry).toMatchObject({ extensionId: EXT, sessionId: null, agentId: null });
  });

  it("never takes the chat from the tool's input", async () => {
    // Purpose: fails if a chat id the caller put in the input could name the
    // chat, with a session bound or without one.
    const seen: Seen[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    start(registry, recorder(seen));
    const input = { chatId: 'someone-elses-chat', sessionId: 'someone-elses-chat' };
    await registry.invoke(TOOL, input);
    await registry.invoke(TOOL, input, boundTo('chat-session-bb'));
    expect(seen.map((s) => s.entry?.sessionId)).toEqual([null, 'chat-session-bb']);
  });

  it('answers only the extension the call belongs to', async () => {
    // Purpose: fails if one extension could read another's open call by its id.
    const seen: { mine: OpenCall | undefined; theirs: OpenCall | undefined }[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    start(registry, (_input, call) => {
      seen.push({
        mine: getOpenCall(call.callId, EXT),
        theirs: getOpenCall(call.callId, 'other-app'),
      });
      return 'ok';
    });
    await registry.invoke(TOOL, {}, boundTo('chat-session-cc'));
    expect(seen[0]!.mine).toBeDefined();
    expect(seen[0]!.theirs).toBeUndefined();
  });

  it('closes the entry when the call answers or throws', async () => {
    // Purpose: fails if a call's id stays usable after the call ended.
    const ids: string[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    let fail = false;
    start(registry, (_input, call) => {
      ids.push(call.callId);
      if (fail) throw new Error('tide is out');
      return 'ok';
    });
    await registry.invoke(TOOL, {}, boundTo('chat-session-dd'));
    fail = true;
    await expect(registry.invoke(TOOL, {}, boundTo('chat-session-dd'))).rejects.toThrow();
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(getOpenCall(id, EXT)).toBeUndefined();
  });

  it('closes the entry when the call times out, is cancelled, or the extension stops', async () => {
    // Purpose: fails if a hung handler, which still holds its id, could use it
    // after its call was ended for it.
    const ids: string[] = [];
    const registry = composeRegistry([], { logger: noopLogger });
    const running = start(registry, (_input, call) => {
      ids.push(call.callId);
      return new Promise(() => undefined);
    });

    vi.useFakeTimers();
    const timedOut = registry.invoke(TOOL, {}).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1_000);
    await timedOut;
    vi.useRealTimers();

    const controller = new AbortController();
    const cancelled = registry
      .invoke(TOOL, {}, { signal: controller.signal })
      .catch((err: unknown) => err);
    await vi.waitFor(() => expect(ids).toHaveLength(2));
    expect(getOpenCall(ids[1]!, EXT)).toBeDefined();
    controller.abort();
    await cancelled;

    const stopped = registry.invoke(TOOL, {}).catch((err: unknown) => err);
    await vi.waitFor(() => expect(ids).toHaveLength(3));
    running.stop();
    await stopped;

    for (const id of ids) expect(getOpenCall(id, EXT)).toBeUndefined();
  });
});
