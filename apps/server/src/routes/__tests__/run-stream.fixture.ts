/**
 * A run whose turn is under way and a reader of its stream over HTTP, for the
 * run stream's tests (spec `send-to-an-agent` §9.2, D9).
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, vi } from 'vitest';
import { ulid } from 'ulidx';
import { noopLogger } from '@dorkos/shared/logger';
import type { StreamEvent } from '@dorkos/shared/types';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initPermissionGate } from '../../services/core/capabilities/permission-enforcement.js';
import { runDoorCapabilities, setRunStreamDeps } from '../../services/runs/sends/run-doors.js';
import type { DirectSendDeps } from '../../services/runs/sends/send-deps.js';
import { createRunEventsRoutes } from '../run-events.js';
import { holdRun, releaseRun } from '../../services/session/turn-port/facts.js';
import { runEventTeller } from '../../services/session/turn-port/run-events.js';
import { createRunFactsSink } from '../../services/runs/run-facts-sink.js';
import { AGENT, type SendWorld } from '../../services/runs/sends/__tests__/send-fixture.js';

/** What each area answers the callers of the stream; allowed unless a test blocks it. */
export function runStreamAreas(areas: Record<string, 'blocked'>): void {
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas, actions: {} } }) as never,
    readAgentPermissions: async () => undefined,
  });
}

/** The stream's route over a real registry, as `http/hono-api.ts` mounts it. */
export function runStreamGroup(deps: DirectSendDeps) {
  runStreamAreas({});
  setRunStreamDeps(deps);
  const registry = composeRegistry([{ name: 'runs', capabilities: runDoorCapabilities }], {
    logger: noopLogger,
    directSendDeps: deps,
  });
  return { path: '/api/runs', routes: createRunEventsRoutes(() => registry) };
}

const held: string[] = [];

/** Let go of every run {@link runningRun} started. */
export function releaseRunningRuns(): void {
  for (const runId of held.splice(0)) releaseRun(runId);
}

/** A run `callerKey` started in `chat`, whose turn has begun. */
export function runningRun(
  world: SendWorld,
  callerKey = 'program:key-a',
  chat = `run-stream-${ulid()}`
): string {
  const runId = ulid();
  holdRun(runId);
  held.push(runId);
  createRunFactsSink(world.record.store).report({
    kind: 'started',
    runId,
    sessionId: chat,
    runtime: 'claude-code',
    runtimeTurnRef: 1,
    openedBy: 'runtime',
  });
  const { seat } = world.store.claimSeat({
    agentId: AGENT,
    caller: { kind: callerKey.split(':')[0] as 'program' | 'agent', key: callerKey },
    conversationKey: chat,
    mintChat: () => chat,
    usable: () => true,
  });
  world.store.record({ runId, seat, requestHash: 'a'.repeat(64), content: 'Draft it.' });
  return runId;
}

/** End a run's turn. */
export function endRun(world: SendWorld, runId: string): void {
  createRunFactsSink(world.record.store).report({ kind: 'ended', runId, ending: 'completed' });
}

/** One parsed SSE frame. */
export interface Frame {
  id?: string;
  event: string;
  data: { seq: number | null; type: string; payload: Record<string, unknown> };
}

/** An open stream: the frames so far, and a wait for more. */
export async function openRunStream(
  server: Server,
  runId: string,
  lastEventId?: string,
  headers: Record<string, string> = {}
) {
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://localhost:${port}/api/runs/${runId}/events`, {
    headers: { ...headers, ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}) },
  });
  const frames: Frame[] = [];
  let raw = '';
  let closed = false;
  if (res.status !== 200)
    return {
      res,
      frames,
      isClosed: () => true,
      until: async () => {},
      ended: async () => {},
      cancel: async () => {},
    };
  const reader = res.body!.getReader();
  const pump = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      // A stream this test cancelled ends here too.
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) break;
      raw += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = raw.indexOf('\n\n')) !== -1) {
        const block = raw.slice(0, cut);
        raw = raw.slice(cut + 2);
        const lines = Object.fromEntries(
          block
            .split('\n')
            .filter((line) => !line.startsWith(':'))
            .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)])
        );
        if (lines.data)
          frames.push({ id: lines.id, event: lines.event, data: JSON.parse(lines.data) });
      }
    }
    closed = true;
  })();
  return {
    res,
    frames,
    isClosed: () => closed,
    until: (n: number) => vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(n)),
    ended: () => pump,
    cancel: () => reader.cancel(),
  };
}

/** Tell one event of a run's turn, as the dispatcher does. */
export const tell = (runId: string, event: { type: StreamEvent['type']; data: unknown }) =>
  runEventTeller(runId)(event as StreamEvent);
