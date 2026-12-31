import type { OpencodeClient } from '@opencode-ai/sdk';
import { vi, type Mock } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import type { ApprovalRouting } from '../messaging/approvals.js';
import { toolPart, toolStateRunning } from './opencode-sse-fixtures.js';
import { noteToolInput } from '../events/permission-input.js';
import { mapPermissionAsked } from '../events/session-event-mapper.js';

/** Let every active wait finish its current check. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A gate clock that moves only when a test tells it to. */
export function steppedTime() {
  let now = Date.UTC(2026, 10, 18, 12);
  let wakers: (() => void)[] = [];
  return {
    now: () => now,
    sleep: (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        wakers.push(resolve);
        signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), {
          once: true,
        });
      }),
    async step(ms: number) {
      now += ms;
      const waking = wakers;
      wakers = [];
      for (const wake of waking) wake();
      await settle();
    },
  };
}

/** Map a heavy request either before or after its running event reaches the turn. */
export function buildRequest(
  turn: ApprovalRouting,
  reply: ReturnType<typeof vi.fn>,
  early: boolean
): { event: StreamEvent; stop: Mock; message: Mock } {
  const sessionID = turn.ocSessionId;
  const input = { command: 'pnpm build' };
  const part = toolPart(sessionID, 'call-a', 'bash', toolStateRunning(input));
  const tool = { messageID: part.messageID, callID: part.callID };
  const info = { id: part.messageID, sessionID, role: 'assistant' };
  const message = vi.fn(async () => ({ data: { info, parts: [part] } }));
  const client = {
    session: { message },
    postSessionIdPermissionsPermissionId: reply,
  } as unknown as OpencodeClient;
  const permissions = { ...turn.permissions, nativeToolInputs: new Map() };
  turn.permissions = permissions;
  if (!early) noteToolInput(permissions.nativeToolInputs, part);
  const stop = vi.fn();
  turn.automaticReply = { client, ownsSession: () => true, stop };
  const [event] = mapPermissionAsked(
    { id: 'perm-a', sessionID, permission: 'bash', tool, metadata: input },
    permissions
  );
  return { event: event!, stop, message };
}
