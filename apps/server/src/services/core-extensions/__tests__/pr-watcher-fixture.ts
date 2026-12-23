/**
 * Fakes for PR Watcher's tests: a made-up GitHub pull request behind a fake
 * `ctx.connections`, and a `ctx.wakes` that keeps fires by event id the way
 * the wake store does, so a repeat is one wake.
 */
import { vi, type Mock } from 'vitest';
import type {
  DataProviderContext,
  ExtensionConnectionEvent,
  ExtensionToolCall,
  WakeRegistration,
} from '@dorkos/extension-api/server';
import register from '../../../core-extensions/pr-watcher/server.js';

/** The tests' starting time. */
export const T0 = Date.parse('2026-01-05T10:00:00Z');

/** A made-up GitHub pull request, acme/site#123, that the test changes. */
export function github() {
  return {
    granted: true,
    spendRefused: false,
    pr: {
      state: 'open',
      merged: false,
      merged_by: null as null | { login: string },
      head: { sha: 'aaaaaaa1' },
    },
    checks: [] as Array<{ id: number; name: string; status: string; conclusion: string | null }>,
    reviews: [] as Array<{ id: number; user: { login: string }; state: string; body: string }>,
    reads: 0,
  };
}
/** The made-up pull request's state. */
export type GitHub = ReturnType<typeof github>;

/** The wake store as the mini app sees it: register once per call, fires kept by event id. */
export function wakeStore() {
  const regs = new Map<string, WakeRegistration & { fired: Map<string, string> }>();
  const firedAt = new Map<string, number[]>();
  return {
    regs,
    api: {
      register: vi.fn(
        async (input: { callId: string; label: string; watches?: string; notAfter?: number }) => {
          const id = `wake-${regs.size + 1}`;
          const reg = {
            id,
            label: input.label,
            watches: input.watches ?? null,
            state: 'active' as const,
            endedBy: null,
            notAfter: input.notAfter ?? T0,
            once: false,
            fireCount: 0,
            createdAt: new Date(T0).toISOString(),
            fired: new Map<string, string>(),
          };
          regs.set(id, reg);
          return reg;
        }
      ),
      fire: vi.fn(
        async (input: {
          registrationId: string;
          eventId: string;
          text: string;
          final?: boolean;
        }) => {
          const reg = regs.get(input.registrationId);
          if (!reg) throw Object.assign(new Error('No such watch.'), { code: 'not_found' });
          if (reg.fired.has(input.eventId))
            return { status: 'repeat' as const, fireId: input.eventId };
          if (reg.state !== 'active') throw Object.assign(new Error('Ended.'), { code: 'ended' });
          // The wake store's limit: 30 fires an hour for one watch.
          const now = Date.now();
          firedAt.set(
            reg.id,
            [...(firedAt.get(reg.id) ?? []), now].filter((t) => t > now - 3_600_000)
          );
          if (firedAt.get(reg.id)!.length > 30) {
            firedAt.get(reg.id)!.pop();
            throw Object.assign(new Error('Too often.'), { code: 'rate_limited' });
          }
          reg.fired.set(input.eventId, input.text);
          reg.fireCount += 1;
          if (input.final) Object.assign(reg, { state: 'fired', endedBy: 'fire' });
          return { status: 'saved' as const, fireId: input.eventId };
        }
      ),
      cancel: vi.fn() as Mock,
      list: vi.fn(async (input?: { registrationIds?: readonly string[] }) =>
        [...regs.values()].filter(
          (r) => !input?.registrationIds || input.registrationIds.includes(r.id)
        )
      ),
    },
  };
}

/** One boot of the mini app: a fresh `register` over the same saved data, GitHub and wakes. */
export async function boot(
  gh: GitHub,
  wakes: ReturnType<typeof wakeStore>,
  saved: { data: unknown }
) {
  let tick: (() => Promise<void>) | null = null;
  let tool: ((input: unknown, call: ExtensionToolCall) => unknown) | null = null;
  let onEvent: ((event: ExtensionConnectionEvent) => void | Promise<void>) | null = null;
  const connections = {
    onEvent: (handler: (event: ExtensionConnectionEvent) => void | Promise<void>) => {
      onEvent = handler;
      return () => {
        onEvent = null;
      };
    },
    status: async () => [{ service: 'github', granted: gh.granted }],
    read: async (op: string, params?: Record<string, unknown>) => {
      if (gh.spendRefused) {
        throw Object.assign(new Error('Refused.'), { code: 'EXTENSION_CONNECTION_SPEND_REFUSED' });
      }
      gh.reads += 1;
      const data =
        op === 'GITHUB_GET_A_PULL_REQUEST'
          ? gh.pr
          : op === 'GITHUB_LIST_CHECK_RUNS_FOR_A_REF'
            ? { check_runs: gh.checks }
            : op === 'GITHUB_LIST_REVIEWS_FOR_A_PULL_REQUEST'
              ? {
                  details: [...gh.reviews]
                    .sort((a, b) => a.id - b.id)
                    .slice((Number(params?.page ?? 1) - 1) * 100, Number(params?.page ?? 1) * 100),
                }
              : [];
      return { status: 'success' as const, data: structuredClone(data) };
    },
  };
  const ctx = {
    wakes: wakes.api,
    connections,
    storage: {
      loadData: async () => structuredClone(saved.data),
      saveData: async (data: unknown) => {
        saved.data = structuredClone(data);
      },
    },
    schedule: (_seconds: number, fn: () => Promise<void>) => {
      tick = fn;
      return () => {};
    },
    tools: {
      handle: (_name: string, fn: (input: unknown, call: ExtensionToolCall) => unknown) => {
        tool = fn;
      },
    },
  } as unknown as DataProviderContext;
  await register({} as never, ctx);
  return {
    call: (input: unknown) =>
      tool!(input, { callId: 'call-1', agentId: 'agent-1', signal: new AbortController().signal }),
    tick: () => tick!(),
    /** Hand the mini app one event, the way `ctx.connections.onEvent` does. */
    deliver: async (event: ExtensionConnectionEvent) => {
      await onEvent!(event);
    },
  };
}
