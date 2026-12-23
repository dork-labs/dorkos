/**
 * The turn gate for changing another agent's access (spec
 * `agent-grant-autonomy` §4.1, §4.4): refused for every turn DorkOS marks,
 * every turn another agent started, and every turn it can't read.
 */
import { describe, expect, it, vi } from 'vitest';
import { noteRoomTurnWords } from '../../core/turn-power/outside-words.js';
import {
  anotherAgentTurnRefusal,
  LIVE_TURN_GATE_SOURCES,
  type TurnGateSources,
} from '../access/turn-gate.js';

const CLEAN: TurnGateSources = {
  hasTurnRecord: () => true,
  marked: () => false,
  agentSenders: () => [],
  launchOrigin: () => 'interactive',
};

const caller = { sessionId: 'session-a', agentPath: '/agents/a' };

describe('another-agent turn gate', () => {
  it('allows a clean turn a person started', () => {
    expect(anotherAgentTurnRefusal(caller, CLEAN)).toBeNull();
    for (const origin of ['room', 'session-relay']) {
      expect(anotherAgentTurnRefusal(caller, { ...CLEAN, launchOrigin: () => origin })).toBeNull();
    }
  });

  it('refuses a marked turn (outsider room or chat text, network hold)', () => {
    expect(anotherAgentTurnRefusal(caller, { ...CLEAN, marked: () => true })).toBe(
      'GRANT_MARKED_TURN'
    );
    for (const origin of ['relay-binding', 'outside-sender', 'connector-event']) {
      expect(anotherAgentTurnRefusal(caller, { ...CLEAN, launchOrigin: () => origin })).toBe(
        'GRANT_MARKED_TURN'
      );
    }
  });

  it("refuses a turn another agent's message, report, steer or room post started", () => {
    expect(anotherAgentTurnRefusal(caller, { ...CLEAN, agentSenders: () => ['session-b'] })).toBe(
      'GRANT_AGENT_STARTED'
    );
    for (const origin of ['agent-dm', 'agent-launch', 'chat-message', 'extension-message']) {
      expect(anotherAgentTurnRefusal(caller, { ...CLEAN, launchOrigin: () => origin })).toBe(
        'GRANT_AGENT_STARTED'
      );
    }
  });

  it("fails closed when it can't tell (E2)", () => {
    expect(anotherAgentTurnRefusal({ sessionId: undefined, agentPath: undefined }, CLEAN)).toBe(
      'GRANT_MARKS_UNREADABLE'
    );
    expect(anotherAgentTurnRefusal(caller, { ...CLEAN, hasTurnRecord: () => false })).toBe(
      'GRANT_MARKS_UNREADABLE'
    );
    expect(anotherAgentTurnRefusal(caller, { ...CLEAN, launchOrigin: () => null })).toBe(
      'GRANT_MARKS_UNREADABLE'
    );
    // A schedule, or a beat another agent's room post may have woken (PR B review M2).
    for (const origin of ['schedule', 'heartbeat']) {
      expect(anotherAgentTurnRefusal(caller, { ...CLEAN, launchOrigin: () => origin })).toBe(
        'GRANT_MARKS_UNREADABLE'
      );
    }
    expect(
      anotherAgentTurnRefusal(caller, {
        ...CLEAN,
        marked: () => {
          throw new Error('unreadable');
        },
      })
    ).toBe('GRANT_MARKS_UNREADABLE');
  });
});

// §4.4's wording rule: until DOR-3969, nothing an agent reads may claim a read
// through a tool or a connected app is caught. The descriptions name the turns
// DorkOS marks and say plainly what isn't covered.
describe('what the narrowing tools say about their limits', () => {
  const BANNED = [/outside content/i, /after reading/i, /external content/i];

  it('never claims to catch a read through a connected app, and says so plainly', async () => {
    const { ACCESS_CHANGE_CAPABILITIES } = await import('../access/access-change-capabilities.js');
    const { NARROWING_MESSAGES } = await import('../access/access-narrowing.js');
    const { APPROVAL_MESSAGES } = await import('../access/access-approval.js');
    const { existsSync, readdirSync, readFileSync } = await import('node:fs');
    const fragmentUrl = new URL(
      '../../../../../../changelog/unreleased/261109-000501-agents-approve-read-requests.md',
      import.meta.url
    );
    // Releases consume the fragment; keep checking the caveat in the shipped text.
    const fragmentExists = existsSync(fragmentUrl);
    const releaseNotes = readFileSync(
      fragmentExists ? fragmentUrl : new URL('../../../../../../CHANGELOG.md', import.meta.url),
      'utf8'
    );
    // Once released, only the lines that carry this caveat are held to the wording rule. The
    // rest of CHANGELOG.md is other releases' notes, which may say "after reading" truthfully.
    const archiveDir = new URL('../../../../../../changelog/archive/', import.meta.url);
    const shipped = [
      releaseNotes,
      ...readdirSync(archiveDir)
        .filter((name) => name.endsWith('.md'))
        .map((name) => readFileSync(new URL(name, archiveDir), 'utf8')),
    ].join('\n');
    const caveatLines = shipped
      .split('\n')
      .filter((line) => /these limits don['’]t cover (?:that case|those cases)/.test(line));
    const texts = [
      ...ACCESS_CHANGE_CAPABILITIES.map((capability) => capability.description),
      ...Object.values(NARROWING_MESSAGES),
      ...Object.values(APPROVAL_MESSAGES),
      ...(fragmentExists ? [releaseNotes] : caveatLines),
    ];
    for (const text of texts) {
      for (const pattern of BANNED) expect(text).not.toMatch(pattern);
    }
    for (const id of [
      'connectors.narrow_agent_access',
      'connectors.approve_request',
      'connectors.undo_access_change',
    ]) {
      const tool = ACCESS_CHANGE_CAPABILITIES.find((capability) => capability.id === id);
      expect(tool?.description).toContain('these limits don’t cover that case');
    }
    // Once the section holding the caveat ages out of CHANGELOG.md, it lives in the archive.
    expect(caveatLines.length).toBeGreaterThan(0);
  });
});

// Giving up your own access skips the gate, so the tool must never reach
// another agent: its input has no agent field, and it always targets the caller.
describe('narrow_own_access only ever reaches the caller', () => {
  it('refuses any agent field, and narrows the calling agent', async () => {
    const { ACCESS_CHANGE_CAPABILITIES } = await import('../access/access-change-capabilities.js');
    const { createServerPrincipal } = await import('../principal/server-principal.js');
    const own = ACCESS_CHANGE_CAPABILITIES.find(
      (capability) => capability.id === 'connectors.narrow_own_access'
    )!;

    for (const field of ['agentId', 'targetAgentId']) {
      expect(
        own.input.safeParse({ connectionId: 'connection-a', to: 'none', [field]: 'agent-b' })
          .success
      ).toBe(false);
    }

    const narrow = vi.fn().mockResolvedValue({ changed: true, changeId: 'change-1' });
    const serverPrincipal = createServerPrincipal({
      kind: 'runtime',
      owner: { kind: 'local_install', installationId: 'install-1' },
      bindingId: 'binding-1',
      runtime: 'claude-code',
      canonicalSessionId: 'session-a',
      agentId: 'agent-a',
      agentPath: '/agents/a',
    });
    await own.invoke(
      { accessChangeDeps: { narrowing: { narrow }, db: {} } } as never,
      { connectionId: 'connection-a', to: 'none' } as never,
      { serverPrincipal } as never
    );
    expect(narrow).toHaveBeenCalledTimes(1);
    expect(narrow.mock.calls[0]![0]).toMatchObject({ agentId: 'agent-a' });
    expect(narrow.mock.calls[0]![1]).toMatchObject({ targetAgentId: 'agent-a' });
  });
});

// Security on DOR-4023 (Nov 8 20:08): the live source the gate reads, on both paths that set it.
describe('the live gate source', () => {
  it('reads a room turn that answered outside words as marked, and the next clean one as not', () => {
    noteRoomTurnWords('session-live', true);
    expect(LIVE_TURN_GATE_SOURCES.marked('session-live', undefined)).toBe(true);
    noteRoomTurnWords('session-live', false);
    expect(LIVE_TURN_GATE_SOURCES.marked('session-live', undefined)).toBe(false);
  });
});

// DOR-4049: an agent learns up front, not only from the refusal, that a
// person's Undo of an approval can't be redone by an agent.
describe('what an agent is told about a person’s Undo', () => {
  it.each(['connectors.approve_request', 'connectors.undo_access_change'])(
    '%s says a person’s Undo is final',
    async (id) => {
      const { ACCESS_CHANGE_CAPABILITIES } =
        await import('../access/access-change-capabilities.js');
      const capability = ACCESS_CHANGE_CAPABILITIES.find((entry) => entry.id === id);
      expect(capability?.description).toContain(
        'If the person undoes an approval, it’s final: you can’t approve that request again.'
      );
    }
  );
});
