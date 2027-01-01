import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { enforceApprovals, PendingApprovalStore } from '../messaging/approvals.js';
import { OpenCodeSessionRegistry } from '../sessions/session-registry.js';
import type { ApprovalRouting } from '../messaging/approvals.js';
import { ApprovalEventSchema } from '@dorkos/shared/schemas';
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import { makeContext } from './event-mapper/event-mapper.fixtures.js';
import { noteToolInput } from '../events/permission-input.js';
import { mapOpenCodeEvent } from '../events/event-mapper.js';
import {
  partUpdated,
  toolPart,
  toolStatePending,
  toolStateRunning,
} from './opencode-sse-fixtures.js';
import { confirmEarlySearch, confirmEarlyShell } from '../messaging/permissions/early-search.js';
import { mapPermissionAsked } from '../events/session-event-mapper.js';

const roots = {
  cwd: '/probe/desk',
  data: '/probe/data',
  home: '/probe/home',
  accounts: [],
  agentFolders: ['/probe/desk'],
  agentHomes: [],
};
const turn: ApprovalRouting = {
  sessionId: 'parent',
  ocSessionId: 'oc-parent',
  cwd: roots.cwd,
  directory: roots.cwd,
  permissions: { pendingPermissionSessions: new Map([['ask', 'oc-child']]) },
  grants: [{ path: roots.data, access: 'write' }],
  protectedRoots: roots,
};
const event: StreamEvent = {
  type: 'approval_required',
  data: {
    toolCallId: 'ask',
    toolName: 'edit',
    input: JSON.stringify({ filepath: '/probe/data/config.json' }),
    timeoutMs: 1,
    startedAt: 1,
    hasSuggestions: false,
  },
};

async function collect(stream: AsyncIterable<StreamEvent>) {
  const result: StreamEvent[] = [];
  for await (const item of stream) result.push(item);
  return result;
}

describe('OpenCode native file refusals', () => {
  it('checks only a running search in the same session, message and call (DOR-3782)', () => {
    const ctx = makeContext();
    const record = (session: string, state: ReturnType<typeof toolStateRunning>) =>
      mapOpenCodeEvent(partUpdated(toolPart(session, 'call', 'grep', state)), ctx);
    const root = (
      permission = 'grep',
      messageID = 'msg_0001',
      metadata: Record<string, unknown> = {}
    ) => {
      const [mapped] = mapPermissionAsked(
        {
          id: 'ask',
          sessionID: 'oc-child',
          permission,
          patterns: ['needle'],
          metadata: { dorkosSearchRoot: '/probe/untrusted', ...metadata },
          tool: { messageID, callID: 'call' },
        },
        ctx
      );
      return JSON.parse((mapped!.data as { input: string }).input).dorkosSearchRoot;
    };
    record('oc-parent', toolStateRunning({ pattern: 'needle', path: '/probe/parent' }));
    expect(root()).toBeUndefined();
    record('oc-child', toolStatePending());
    expect(root()).toBeUndefined();
    record('oc-child', toolStateRunning({ pattern: 'needle', path: '/probe/child' }));
    expect(root()).toBe('/probe/child');
    expect(root('grep', 'msg_0001', { path: '/probe/other' })).toBeUndefined();
    expect(root('grep', 'msg_0001', { pattern: 'other' })).toBeUndefined();
    expect(root('glob')).toBeUndefined();
    expect(root('grep', 'other')).toBeUndefined();
    record('oc-child', toolStatePending({ path: '/probe/partial' }));
    expect(root()).toBeUndefined();
    record('oc-child', toolStateRunning({ pattern: 'needle', path: 42 }));
    expect(root()).toBeUndefined();
    record('oc-child', toolStateRunning({ pattern: 'needle' }));
    expect(root()).toBe('.');
  });

  it('uses a running shell on the original client and never takes its folder from the ask', async () => {
    const sessionID = turn.ocSessionId;
    const ctx = makeContext();
    const tool = { messageID: 'msg_0001', callID: 'call' };
    const command = 'touch marker';
    noteToolInput(
      ctx.nativeToolInputs!,
      toolPart(sessionID, tool.callID, 'bash', toolStateRunning({ command, workdir: 'stale' }), {
        messageID: 'msg_old',
      })
    );
    const [event] = mapPermissionAsked(
      {
        id: 'ask',
        sessionID,
        permission: 'bash',
        tool,
        metadata: { command, dorkosWorkdir: 'wrong' },
      },
      ctx
    );
    const ask = ApprovalEventSchema.parse(event!.data);
    expect(JSON.parse(ask.input)).toEqual({ command });
    const info = { role: 'assistant', sessionID, id: tool.messageID };
    const part = toolPart(
      sessionID,
      tool.callID,
      'bash',
      toolStateRunning({ command, workdir: 'notes' })
    );
    const message = vi.fn();
    const controller = new AbortController();
    let owns = true;
    const owner = {
      client: { session: { message } } as unknown as OpencodeClient,
      ownsSession: () => owns,
      stop: vi.fn(),
    };
    const read = async () => {
      const checked = await confirmEarlyShell(
        {
          ...turn,
          permissions: ctx,
          automaticReply: owner,
          directory: '/probe/resumed',
          signal: controller.signal,
        },
        ask
      );
      return checked && JSON.parse(checked.input).dorkosWorkdir;
    };
    message.mockResolvedValue({ data: { info, parts: [part] } });
    expect(await read()).toBe('notes');
    expect(message).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: sessionID, messageID: tool.messageID },
        query: { directory: '/probe/resumed' },
      })
    );
    for (const bad of [
      [part, part],
      [{ ...part, sessionID: 'other' }],
      [{ ...part, messageID: 'other' }],
      [{ ...part, callID: 'other' }],
      [{ ...part, tool: 'edit' }],
      [{ ...part, state: toolStatePending() }],
      [{ ...part, state: toolStateRunning({ command, workdir: 42 }) }],
      [{ ...part, state: toolStateRunning({ command: 'touch other' }) }],
    ]) {
      message.mockResolvedValueOnce({ data: { info, parts: bad } });
      expect(await read()).toBeUndefined();
    }
    message.mockResolvedValueOnce({
      data: { info, parts: [{ ...part, state: toolStateRunning({ command }) }] },
    });
    expect(await read()).toBeNull();
    message.mockImplementationOnce(async () => {
      owns = false;
      return { data: { info, parts: [part] } };
    });
    expect(await read()).toBeUndefined();
    owns = true;
    message.mockImplementationOnce(async () => {
      controller.abort();
      return { data: { info, parts: [part] } };
    });
    expect(await read()).toBeUndefined();
  });

  it.each(['different command', 'stale part', 'timeout', 'lost owner', 'resolved ask'])(
    'never approves an early shell on %s, even at Full',
    async (failure) => {
      const sessionID = turn.ocSessionId;
      const permissions = makeContext();
      const tool = { messageID: 'msg_0001', callID: 'call' };
      if (failure === 'stale part') {
        noteToolInput(
          permissions.nativeToolInputs!,
          toolPart(sessionID, tool.callID, 'bash', toolStateRunning({ command: 'ls' }), {
            messageID: 'msg_old',
          })
        );
      }
      const [ask] = mapPermissionAsked(
        { id: 'ask', sessionID, permission: 'bash', tool, metadata: { command: 'ls' } },
        permissions
      );
      const reply = vi.fn().mockResolvedValue({ data: true });
      let owns = true;
      const message = async () => {
        if (failure === 'stale part') return { error: 'unknown message' };
        if (failure === 'timeout') return new Promise(() => {});
        if (failure === 'lost owner') owns = false;
        if (failure === 'resolved ask') permissions.pendingPermissionSessions.delete('ask');
        const command = failure === 'different command' ? 'pwd' : 'ls';
        return {
          data: {
            info: { id: tool.messageID, role: 'assistant', sessionID },
            parts: [toolPart(sessionID, tool.callID, 'bash', toolStateRunning({ command }))],
          },
        };
      };
      const client = {
        session: { message },
        postSessionIdPermissionsPermissionId: reply,
      } as unknown as OpencodeClient;
      const registry = new OpenCodeSessionRegistry();
      registry.register(turn.sessionId, { permissionMode: 'bypassPermissions' });
      const provider = { getClient: vi.fn() } as unknown as OpenCodeClientProvider;
      vi.useFakeTimers();
      try {
        const result = collect(
          enforceApprovals(
            { registry, provider, approvals: new PendingApprovalStore() },
            {
              ...turn,
              permissions,
              automaticReply: { client, ownsSession: () => owns, stop: vi.fn() },
            },
            ask!
          )
        );
        await vi.runAllTimersAsync();
        const events = await result;
        expect(provider.getClient).not.toHaveBeenCalled();
        if (failure === 'lost owner' || failure === 'resolved ask') {
          expect(events).toEqual([]);
          expect(reply).not.toHaveBeenCalled();
        } else {
          expect(events).toMatchObject([{ type: 'permission_denied' }]);
          expect(reply).toHaveBeenCalledExactlyOnceWith({
            path: { id: sessionID, permissionID: 'ask' },
            body: { response: 'reject' },
            signal: expect.any(AbortSignal),
          });
        }
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('confirms only an exact live search when the ask precedes its running event', async () => {
    const ctx = makeContext();
    const sessionID = 'oc-child';
    const tool = { messageID: 'msg_0001', callID: 'call' };
    const metadata = { pattern: 'needle', path: 'public' };
    const [ask] = mapPermissionAsked(
      { id: 'ask', sessionID, permission: 'grep', metadata, tool },
      ctx
    );
    if (ask?.type !== 'approval_required') throw new Error('Missing search ask');
    const info = { role: 'assistant', sessionID, id: tool.messageID };
    const part = toolPart(sessionID, tool.callID, 'grep', toolStateRunning(metadata));
    const message = vi.fn();
    const owner = {
      client: { session: { message } } as unknown as OpencodeClient,
      ownsSession: () => true,
      stop: vi.fn(),
    };
    const read = async () => {
      const checked = await confirmEarlySearch(
        { ...turn, permissions: ctx, automaticReply: owner },
        ApprovalEventSchema.parse(ask.data),
        sessionID
      );
      return JSON.parse(checked.input).dorkosSearchRoot;
    };
    message.mockResolvedValue({ data: { info, parts: [part] } });
    expect(await read()).toBe('public');
    expect(message).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: sessionID, messageID: tool.messageID },
        query: { directory: turn.directory },
      })
    );
    for (const data of [
      { info: { ...info, role: 'user' }, parts: [part] },
      { info: { ...info, id: 'other' }, parts: [part] },
      { info, parts: [part, part] },
      { info, parts: [{ ...part, sessionID: 'parent' }] },
      { info, parts: [{ ...part, callID: 'other' }] },
      { info, parts: [{ ...part, state: toolStatePending(metadata) }] },
      { info, parts: [{ ...part, state: toolStateRunning({ ...metadata, path: 'other' }) }] },
    ]) {
      message.mockResolvedValue({ data });
      expect(await read()).toBeUndefined();
    }
    message.mockRejectedValueOnce(new Error('unavailable'));
    expect(await read()).toBeUndefined();
    message.mockImplementationOnce(async () => {
      ctx.pendingPermissionSessions.delete('ask');
      return { data: { info, parts: [part] } };
    });
    expect(await read()).toBeUndefined();
  });

  it('also scans the native session folder on a resumed search', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'search-test-'));
    const directory = mkdtempSync(path.join(tmpdir(), 'resume-test-'));
    try {
      for (const base of [cwd, directory]) mkdirSync(path.join(base, 'notes'));
      const reply = vi.fn().mockResolvedValue({ data: true });
      const provider = {
        getClient: async () => ({ postSessionIdPermissionsPermissionId: reply }),
      } as unknown as OpenCodeClientProvider;
      const deps = {
        provider,
        registry: new OpenCodeSessionRegistry(),
        approvals: new PendingApprovalStore(),
      };
      const resumed = {
        ...turn,
        cwd,
        directory,
        protectedRoots: { ...roots, cwd, agentFolders: [cwd] },
      };
      const search = (folder: string) =>
        collect(
          enforceApprovals(deps, resumed, {
            type: 'approval_required',
            data: {
              toolCallId: 'ask',
              timeoutMs: 1,
              startedAt: 1,
              hasSuggestions: false,
              toolName: 'grep',
              input: JSON.stringify({ dorkosSearchRoot: folder }),
            },
          })
        );
      await search('notes');
      writeFileSync(path.join(directory, 'notes', 'prod.env'), 'SAMPLE=fixture');
      await search('notes');
      await search('.');
      expect(reply.mock.calls.map(([call]) => call.body.response)).toEqual([
        'once',
        'reject',
        'reject',
      ]);
    } finally {
      for (const root of [cwd, directory]) rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(['default', 'acceptEdits', 'bypassPermissions'])(
    'beats grants in %s and replies to the child that asked',
    async (mode) => {
      const respond = vi.fn().mockResolvedValue({ data: true });
      const provider = {
        getClient: async () => ({ postSessionIdPermissionsPermissionId: respond }),
      } as unknown as OpenCodeClientProvider;
      const registry = new OpenCodeSessionRegistry();
      registry.register('parent', { permissionMode: mode });
      expect(
        await collect(
          enforceApprovals(
            { provider, registry, approvals: new PendingApprovalStore() },
            turn,
            event
          )
        )
      ).toEqual([]);
      expect(respond).toHaveBeenCalledWith({
        path: { id: 'oc-child', permissionID: 'ask' },
        body: { response: 'reject' },
      });
    }
  );

  it('never changes an undelivered refusal into an approval card', async () => {
    const provider = {
      getClient: async () => {
        throw new Error('sidecar unavailable');
      },
    } as unknown as OpenCodeClientProvider;
    await expect(
      collect(
        enforceApprovals(
          {
            provider,
            registry: new OpenCodeSessionRegistry(),
            approvals: new PendingApprovalStore(),
          },
          turn,
          event
        )
      )
    ).rejects.toThrow('sidecar unavailable');
  });
});
