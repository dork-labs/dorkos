/**
 * The `agent-shell` caller bar (DOR-5645): the `chat-turn` check, for a command in the turn's
 * own shell on this computer. A call through any other door is refused before any read; a token
 * whose own chat's turn has ended answers `CALL_ENDED`; every other refusal is the fixed
 * `CHAT_TOKEN_REQUIRED`. Compose holds it to the `chat-turn` bar's declaration rules.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry } from '../index.js';
import { defineCapability } from '../capability-definition.js';
import { agentShellOf } from '../context/agent-shell-bar.js';
import type { ChatTurnPorts } from '../context/caller-chat.js';
import { createCapabilityAttributionObserver } from '../../agent-identity/capability-attribution.js';

const CHAT = '3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f';
const AGENT_PATH = '/agents/ana';
const identity = {
  agentPath: AGENT_PATH,
  displayName: 'Ana',
  createdAt: '2026-11-28T00:00:00.000Z',
  chatId: CHAT,
};
const shell = { agentShellDoor: true } as const;

/** Ports for one chat of Ana's; `live` decides whether it is mid-turn. */
function ports(overrides: Partial<ChatTurnPorts> & { live?: boolean } = {}): ChatTurnPorts {
  const live = overrides.live ?? true;
  return {
    agentIdForPath: (path) => (path === AGENT_PATH ? 'agent-ana' : undefined),
    resolveChat: (id) => id,
    liveRun: () => (live ? { agentId: 'agent-ana' } : undefined),
    projectorBusy: () => false,
    chatAgentPath: async () => AGENT_PATH,
    ...overrides,
  };
}

const code = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'passed',
    (error: { payload?: { code?: string } }) => error.payload?.code
  );

describe('agentShellOf', () => {
  it("passes a command in the chat's live turn, naming that chat", async () => {
    await expect(
      agentShellOf({ chatTurnDeps: ports() }, { identity, request: shell })
    ).resolves.toEqual({ chatId: CHAT, agentPath: AGENT_PATH });
  });

  it.each([
    ['MCP or in-process, with no HTTP request', undefined],
    ['a browser page, a cookie or the network (not the shell door)', { agentShellDoor: false }],
  ])('refuses %s before reading anything', async (_name, request) => {
    const liveRun = vi.fn();
    const deps = { chatTurnDeps: ports({ liveRun }) };
    expect(await code(agentShellOf(deps, { identity, request }))).toBe('CHAT_TOKEN_REQUIRED');
    expect(liveRun).not.toHaveBeenCalled();
  });

  it('answers CALL_ENDED for the chat’s own token once its turn has ended', async () => {
    const deps = { chatTurnDeps: ports({ live: false }) };
    expect(await code(agentShellOf(deps, { identity, request: shell }))).toBe('CALL_ENDED');
  });

  it.each([
    ['no agent token', { identity: undefined }, ports()],
    ['a token with no chat hold', { identity: { ...identity, chatId: undefined } }, ports()],
    ['a revoked token', { identity: { ...identity, inactive: 'revoked' as const } }, ports()],
    [
      'a principal that names another chat',
      {
        identity,
        serverPrincipal: { claims: { kind: 'runtime', canonicalSessionId: 'another-chat' } },
      },
      ports(),
    ],
    [
      'an ended turn in a chat that belongs to another agent',
      { identity },
      ports({ live: false, chatAgentPath: async () => '/agents/bo' }),
    ],
    ['a registry with no reads', { identity }, undefined],
  ])('refuses %s with the fixed code', async (_name, facts, chatTurnDeps) => {
    const answer = await code(agentShellOf({ chatTurnDeps }, { ...facts, request: shell }));
    expect(answer).toBe('CHAT_TOKEN_REQUIRED');
  });
});

const barred = defineCapability({
  id: 'testbar.agent_shell',
  title: 'Barred',
  description: 'Behind the agent-shell bar.',
  tier: 'observe',
  area: null,
  areaNote: 'a test',
  input: z.object({}).strict(),
  output: z.unknown(),
  surfaces: {
    http: { method: 'post', path: '/api/testbar/agent-shell', callerBar: 'agent-shell' },
  },
  invoke: async (_deps, _input, context) => context.chatTurn,
});

const compose = (capability: typeof barred) =>
  composeRegistry([{ name: 'testbar', capabilities: [capability] }], { logger: noopLogger });

describe('compose', () => {
  it('takes the bar on an HTTP surface with no MCP surface', () => {
    expect(() => compose(barred)).not.toThrow();
  });

  it('refuses the bar beside an MCP surface, which would skip the shell door', () => {
    const http = barred.surfaces.http!;
    const withMcp = {
      ...barred,
      surfaces: { http, mcp: { toolName: 'testbar_agent_shell', servers: ['in-session'] } },
    } as typeof barred;
    expect(() => compose(withMcp)).toThrow(/has the agent-shell bar, so it has no MCP surface/);
  });

  it('refuses the bar beside a CLI verb: the shell’s door is its own HTTP path only', () => {
    const withCli = {
      ...barred,
      surfaces: { ...barred.surfaces, cli: { verb: 'testbar-agent-shell' } },
    } as unknown as typeof barred;
    expect(() => compose(withCli)).toThrow(/has the agent-shell bar, so it has no CLI verb/);
  });

  it('keeps a door out of Activity: the real call it makes is recorded once, as its own', () => {
    const activity = { record: vi.fn() };
    const observe = createCapabilityAttributionObserver(activity as never);
    observe({
      capability: barred,
      context: { identity } as never,
      ok: false,
      error: new Error('a card'),
    } as never);
    expect(activity.record).not.toHaveBeenCalled();
  });

  it('refuses an in-process call through the registry, with no HTTP request', async () => {
    const registry = compose(barred);
    await expect(registry.invoke('testbar.agent_shell', {}, { identity })).rejects.toMatchObject({
      payload: { code: 'CHAT_TOKEN_REQUIRED' },
    });
  });
});
