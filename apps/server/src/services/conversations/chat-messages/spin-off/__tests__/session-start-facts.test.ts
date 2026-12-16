/**
 * What `session_start` reads before it passes Full on unnamed (DOR-3147): a call
 * that raised an approval card (the gate's own view, handed in, Security S2), a
 * held agent, or an unknown answer all keep Full named, and what a person set
 * falls back to the configured default.
 */
import { startServices } from '../../../../../startup/agent-tool-reach/session-start.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  personSet: undefined as ((agentPath: string) => string | null) | undefined,
  defaultStop: 'autonomy' as string | null,
}));

vi.mock('../../../../core/capabilities/permission-enforcement.js', () => ({
  permissionGateSources: () => ({ personSetFilesAndCommands: state.personSet }),
}));
vi.mock('../../../../session/resolution/resolve-session-defaults.js', () => ({
  resolveUnattendedDefaultStop: () => state.defaultStop,
}));

const { startLevelFacts } =
  await import('../../../../conversations/chat-messages/spin-off/facts.js');

const runtime = { getCapabilities: () => ({ settings: { configSection: 'claudeCode' } }) };
const facts = (over: { agentPath?: string; name?: string; raisedCard?: boolean } = {}) =>
  startLevelFacts(
    startServices,
    {
      agentPath: over.agentPath ?? '/agents/builder',
      name: over.name ?? 'builder',
      chat: { sessionId: 'caller' },
      raisedCard: 'raisedCard' in over ? over.raisedCard : false,
    },
    runtime as never,
    { prompt: 'go', cwd: '/work' }
  );

beforeEach(() => {
  state.personSet = () => null;
  state.defaultStop = 'autonomy';
});

describe('startLevelFacts', () => {
  it('lets Full pass on unnamed when the gate raised no card', async () => {
    expect(await facts()).toEqual({ personSetStop: 'autonomy', fullUnnamedAllowed: true });
  });

  it('keeps Full named when the gate raised a card, or no gate said', async () => {
    expect((await facts({ raisedCard: true })).fullUnnamedAllowed).toBe(false);
    expect((await facts({ raisedCard: undefined })).fullUnnamedAllowed).toBe(false);
  });

  it('keeps Full named for the agents held as they are (Cloud, marketing)', async () => {
    expect(
      (await facts({ agentPath: '/work/dorkos-cloud', name: 'cloud' })).fullUnnamedAllowed
    ).toBe(false);
    expect((await facts({ name: 'dorkos-marketing' })).fullUnnamedAllowed).toBe(false);
  });

  it('reads what a person set, else the configured default, else unknown', async () => {
    state.personSet = () => 'act';
    expect((await facts()).personSetStop).toBe('act');
    state.personSet = () => null;
    state.defaultStop = 'ask';
    expect((await facts()).personSetStop).toBe('ask');
    state.personSet = () => 'unknown';
    expect((await facts()).personSetStop).toBe('unknown');
    state.personSet = undefined;
    expect((await facts()).personSetStop).toBe('unknown');
  });
});
