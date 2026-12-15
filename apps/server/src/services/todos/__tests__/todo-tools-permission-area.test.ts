/**
 * DOR-3953: every to-do tool follows the To-dos permission area. Before, the `todos.*` tools (the
 * ones that start another agent's turn) had no area, so a person who set To-dos to Blocked still
 * left the stronger tools running.
 *
 * Driven through the boot composer, the real registry and the real permission gate.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type {
  AgentPermissions,
  PermissionPreset,
  PermissionState,
} from '@dorkos/shared/permissions';

import { composeDorkOsCapabilityRegistry } from '../../core/self-description/dorkos-registry.js';
import type { CapabilityDeps } from '../../core/capabilities/index.js';
import type { CapabilityRegistry } from '../../core/capabilities/registry.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../core/capabilities/permission-enforcement.js';
import { ApprovalService } from '../../core/approvals/index.js';
import { eventFanOut } from '../../core/event-fan-out.js';
import type { AgentIdentity } from '../../core/agent-identity/agent-identity-service.js';

const ANA: AgentIdentity = {
  agentPath: '/agents/ana',
  displayName: 'Ana',
  createdAt: '2026-11-22T09:00:00.000Z',
};

/** Every to-do tool, with an input it accepts and whether it only reads. */
const CALLS = [
  ['todo_promises.add', { what: 'Send the made-up quote' }, 'write'],
  ['todo_promises.update', { id: 'todo-1', state: 'kept' }, 'write'],
  ['todo_promises.list', {}, 'read'],
  ['todos.add', { what: 'Draft the made-up brief', assignee: 'agent-bo' }, 'write'],
  ['todos.update', { id: 'todo-1', state: 'kept' }, 'write'],
  ['todos.run_again', { id: 'todo-1' }, 'write'],
  ['todos.list', {}, 'read'],
] as const;

describe('every to-do tool and the To-dos area (DOR-3953)', () => {
  let registry: CapabilityRegistry;
  let reached: Mock;
  let preset: PermissionPreset | null;
  let defaults: {
    areas: Record<string, PermissionState>;
    actions: Record<string, PermissionState>;
  };
  let agent: AgentPermissions | undefined;

  beforeEach(() => {
    preset = null;
    defaults = { areas: {}, actions: {} };
    agent = undefined;
    reached = vi.fn(() => ({ id: 'todo-1' }));
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({
      readConfig: () => ({ preset, defaults }),
      readAgentPermissions: async () => agent,
    });
    const deps: CapabilityDeps = {
      logger: noopLogger,
      todoPromiseDeps: {
        service: {
          create: reached,
          update: reached,
          list: vi.fn((...args: unknown[]) => (reached(...args), [])),
          get: vi.fn(() => undefined),
        } as never,
        agentIdForPath: () => 'agent-ana',
      },
      todoDeps: {
        todos: {
          create: reached,
          update: reached,
          list: vi.fn((...args: unknown[]) => (reached(...args), { todos: [] })),
        } as never,
        agentIdForPath: () => 'agent-ana',
        parentOf: () => undefined,
        readSource: () => undefined,
        agentInRoom: () => false,
        runAgain: vi.fn(
          (...args: unknown[]) => (reached(...args), { todo: { id: 'todo-1' }, run: 'queued' })
        ) as never,
      },
    };
    registry = composeDorkOsCapabilityRegistry(deps);
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  /** Call as Ana, returning 'ran' or the gate's refusal payload. */
  async function callAsAna(id: string, input: unknown) {
    try {
      await registry.invoke(id, input, {
        identity: ANA,
        sessionId: 'session-ana',
        retryChannel: 'mcp-argument',
      });
      return 'ran' as const;
    } catch (err) {
      const decision = (err as { decision?: { payload: Record<string, unknown> } }).decision;
      if (!decision) throw err;
      return decision.payload;
    }
  }

  it('carries all seven to-do tools', () => {
    const ids = registry.capabilities.map((c) => c.id).filter((id) => /^todo/.test(id));
    expect(ids.sort()).toEqual(CALLS.map(([id]) => id).sort());
  });

  it('declares the To-dos area on every to-do tool it carries', () => {
    for (const capability of registry.capabilities.filter((c) => /^todo/.test(c.id))) {
      expect(capability.area, capability.id).toBe('todos');
    }
  });

  it('runs every to-do tool when nothing is set (the control)', async () => {
    for (const [id, input] of CALLS) expect(await callAsAna(id, input), id).toBe('ran');
    expect(reached).toHaveBeenCalled();
  });

  it("refuses every to-do tool, reaching nothing, when the agent's To-dos area is Blocked", async () => {
    agent = { areas: { todos: 'blocked' } };
    for (const [id, input] of CALLS) {
      expect(await callAsAna(id, input), id).toMatchObject({
        status: 'denied',
        reason: 'permission_blocked',
      });
    }
    expect(reached).not.toHaveBeenCalled();
  });

  it('refuses every to-do tool when the To-dos area is Blocked for everyone', async () => {
    defaults = { areas: { todos: 'blocked' }, actions: {} };
    for (const [id, input] of CALLS) {
      expect(await callAsAna(id, input), id).toMatchObject({ reason: 'permission_blocked' });
    }
    expect(reached).not.toHaveBeenCalled();
  });

  it('asks before every writing to-do tool when the To-dos area is Ask', async () => {
    agent = { areas: { todos: 'ask' } };
    for (const [id, input] of CALLS.filter(([, , kind]) => kind === 'write')) {
      expect(await callAsAna(id, input), id).toMatchObject({ status: 'approval_required' });
    }
    expect(reached).not.toHaveBeenCalled();
  });

  it('lets the reading to-do tools through on Ask, as every read is', async () => {
    agent = { areas: { todos: 'ask' } };
    for (const [id, input] of CALLS.filter(([, , kind]) => kind === 'read')) {
      expect(await callAsAna(id, input), id).toBe('ran');
    }
  });

  it('runs every to-do tool when the To-dos area is Allowed', async () => {
    agent = { areas: { todos: 'allowed' } };
    for (const [id, input] of CALLS) expect(await callAsAna(id, input), id).toBe('ran');
    expect(reached).toHaveBeenCalled();
  });
});
