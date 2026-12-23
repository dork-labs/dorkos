/**
 * `end_beat` and the live beat-turn registry (spec `heartbeats` §7.2, §8), and
 * the stranger's-turn flag a capability reads (PRINCIPLES §1).
 *
 * Driven through the real `registry.invoke` with the real permission resolver,
 * so "cannot be blocked by an area" is the gate's answer, not a restatement.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentPermissions, PermissionPreset } from '@dorkos/shared/permissions';
import { PERMISSION_AREA_IDS } from '@dorkos/shared/permissions';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/registry.js';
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
import {
  heartbeatDomain,
  setMarkedRaisePort,
  setRaiseRecipientCheck,
  withBeatBypassCount,
} from '../heartbeat-capabilities.js';
import {
  isBeatTurn,
  liveBeatTurn,
  noteBeatBypass,
  noteNonBeatMessage,
  noteTurnStarted,
  registerBeatTurn,
  resetBeatTurns,
  settleBeatTurn,
} from '../beat-turns.js';
import { todoPromisesDomain } from '../../todos/todo-promise-capabilities.js';

const juno: AgentIdentity = {
  agentPath: '/agents/juno',
  displayName: 'Juno',
  createdAt: '2026-10-10T09:00:00.000Z',
};

let registry: CapabilityRegistry;
let preset: PermissionPreset | null;
let agentPermissions: AgentPermissions | undefined;

beforeEach(() => {
  preset = null;
  agentPermissions = undefined;
  const db = createTestDb();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(db) });
  initPermissionGate({
    readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => agentPermissions,
  });
  registry = composeRegistry([heartbeatDomain, todoPromisesDomain], {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    todoPromiseDeps: {
      service: { create: vi.fn(), update: vi.fn(), list: vi.fn(() => []), get: vi.fn() },
      agentIdForPath: () => 'agent-juno',
    },
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  resetBeatTurns();
  setRaiseRecipientCheck(undefined);
  setMarkedRaisePort(undefined);
  vi.restoreAllMocks();
});

/** Call `end_beat` from a chat, as the in-session server does. */
function endBeat(sessionId: string, input: Record<string, unknown> = { summary: 'Checked.' }) {
  return registry.invoke('heartbeat.end_beat', input, {
    identity: juno,
    sessionId,
    mcpServer: 'in-session',
    retryChannel: 'mcp-argument',
  }) as Promise<{ ok: boolean; code?: string }>;
}

describe('end_beat', () => {
  it('refuses outside a beat with NOT_A_BEAT', async () => {
    expect(await endBeat('chat-1')).toMatchObject({ ok: false, code: 'NOT_A_BEAT' });
  });

  it('hands the ending to the runner once, then refuses with ALREADY_ENDED', async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    const first = await endBeat('beat-chat', {
      summary: 'Sent the reminder.',
      raises: [{ text: 'Acme paid.', rung: 'dm' }],
    });
    expect(first).toEqual({ ok: true, raises: 1 });
    expect(liveBeatTurn('beat-chat')?.ended?.summary).toBe('Sent the reminder.');
    expect(await endBeat('beat-chat')).toMatchObject({ ok: false, code: 'ALREADY_ENDED' });
  });

  it("treats a person's turn in the beat chat as ordinary, not a beat", async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    noteTurnStarted('beat-chat', 'm1');
    expect(isBeatTurn('beat-chat')).toBe(true);
    // The person types: their message starts a turn of its own.
    noteTurnStarted('beat-chat', 'person-message');
    expect(isBeatTurn('beat-chat')).toBe(false);
    expect(await endBeat('beat-chat')).toMatchObject({ ok: false, code: 'NOT_A_BEAT' });
  });

  it('takes no call once the beat settled, but is still a beat for the racing status change', async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    settleBeatTurn('beat-chat');
    expect(isBeatTurn('beat-chat')).toBe(true);
    expect(await endBeat('beat-chat')).toMatchObject({ ok: false, code: 'NOT_A_BEAT' });
  });

  it('cannot be stopped by an area set to Blocked or Ask', async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    preset = 'careful';
    agentPermissions = {
      areas: Object.fromEntries(PERMISSION_AREA_IDS.map((area) => [area, 'blocked'])),
    } as AgentPermissions;
    expect(await endBeat('beat-chat')).toMatchObject({ ok: true });

    resetBeatTurns();
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b2', messageId: 'm2' });
    agentPermissions = {
      areas: Object.fromEntries(PERMISSION_AREA_IDS.map((area) => [area, 'ask'])),
    } as AgentPermissions;
    expect(await endBeat('beat-chat')).toMatchObject({ ok: true });
  });

  it('stops being a beat once a message that is not the beat enters the chat', async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    noteNonBeatMessage('beat-chat');
    expect(await endBeat('beat-chat')).toMatchObject({ ok: false, code: 'NOT_A_BEAT' });
  });

  it('refuses a raise to somebody unknown, ends nothing, and resolves a known one', async () => {
    setRaiseRecipientCheck((to) =>
      to === 'owner-alias'
        ? { ok: true, accountId: 'acct-owner' }
        : { ok: false, code: 'UNKNOWN_RECIPIENT', error: `Nobody here has the id "${to}".` }
    );
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    const refused = await endBeat('beat-chat', {
      summary: 'x',
      raises: [{ text: 'Hi', rung: 'dm', to: 'stranger@example.com' }],
    });
    expect(refused).toMatchObject({ ok: false, code: 'UNKNOWN_RECIPIENT' });
    expect(liveBeatTurn('beat-chat')?.ended).toBeNull();
    expect(
      await endBeat('beat-chat', {
        summary: 'x',
        raises: [{ text: 'Hi', rung: 'dm', to: 'owner-alias' }],
      })
    ).toMatchObject({ ok: true });
    expect(liveBeatTurn('beat-chat')?.ended?.raises?.[0]?.to).toBe('acct-owner');
  });

  it('is declared in no permission area, in-session only', () => {
    const capability = heartbeatDomain.capabilities[0]!;
    expect(capability.area).toBeNull();
    expect(capability.tier).toBe('act');
    expect(capability.surfaces.mcp?.servers).toEqual(['in-session']);
  });
});

describe("a marked beat's room raises (fewer asks §8.2.1)", () => {
  const raises = [
    { text: 'Words a stranger asked for.', rung: 'room', roomId: 'r-guest' },
    { text: 'Team news.', rung: 'room', roomId: 'r-team' },
  ];
  const port = (marked: boolean) => ({
    readOutsideWords: () => marked,
    refused: vi.fn(),
    teamOnly: (roomId: string) => roomId === 'r-team',
  });

  it('leaves out a room raise for a room with outsiders, and records it', async () => {
    const marked = port(true);
    setMarkedRaisePort(marked);
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    // Refused, so nothing is left out yet and nothing is recorded.
    const report = { summary: 'Checked.', raises, report: 'Not a report beat.' };
    expect(await endBeat('beat-chat', report)).toMatchObject({ code: 'NOT_A_REPORT_BEAT' });
    expect(marked.refused).not.toHaveBeenCalled();
    expect(await endBeat('beat-chat', { summary: 'Checked.', raises })).toEqual({
      ok: true,
      raises: 1,
    });
    expect(liveBeatTurn('beat-chat')?.ended?.raises).toEqual([raises[1]]);
    expect(marked.refused).toHaveBeenCalledTimes(1);
    // The mark rides on the ended turn, so the beat's row and what it raised keep it.
    expect(liveBeatTurn('beat-chat')?.marked).toBe(true);
  });

  it('keeps every room raise from a clean beat', async () => {
    setMarkedRaisePort(port(false));
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    await endBeat('beat-chat', { summary: 'Checked.', raises });
    expect(liveBeatTurn('beat-chat')?.ended?.raises).toEqual(raises);
    expect(liveBeatTurn('beat-chat')?.marked).toBe(false);
  });

  it('counts a beat as marked when nothing wired how to read its mark', async () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    await endBeat('beat-chat', { summary: 'Checked.' });
    expect(liveBeatTurn('beat-chat')?.marked).toBe(true);
  });
});

describe('bypass counting', () => {
  it("counts a beat's direct room post and note, and nothing outside a beat", () => {
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'm1' });
    const observer = withBeatBypassCount();
    const roomPost = { id: 'rooms.post' } as never;
    observer({ capability: roomPost, context: { sessionId: 'beat-chat' }, ok: true });
    observer({ capability: roomPost, context: { sessionId: 'other-chat' }, ok: true });
    observer({ capability: roomPost, context: { sessionId: 'beat-chat' }, ok: false });
    noteBeatBypass('beat-chat');
    // A note from another chat of the same agent is not the beat's.
    noteBeatBypass('agent-juno-other-chat');
    expect(liveBeatTurn('beat-chat')?.bypass).toBe(2);
  });
});
