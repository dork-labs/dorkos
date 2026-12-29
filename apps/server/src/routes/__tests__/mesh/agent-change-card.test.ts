/**
 * An agent's change to an agent, in a turn that read words from outside the team, over every field
 * the update takes: it waits on a card that shows the new value to the person alone, or it is
 * refused with no card. Nobody is asked to say yes to a change they can't see, or can't make.
 */
import type { MeshCore } from '@dorkos/mesh';
import { UpdateAgentRequestSchema } from '@dorkos/shared/mesh-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../../lib/logger.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  composeRegistry,
  type CapabilityRegistry,
} from '../../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/permission-enforcement.js';
import {
  CapabilityGateRefusal,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/tier-enforcement.js';
import { eventFanOut } from '../../../services/core/event-fan-out.js';
import {
  noteChosenTurn,
  resetChosenTurns,
} from '../../../services/core/turn-power/full-autonomy.js';
import {
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../../services/core/turn-power/mark-record/mark-outcomes.js';
import {
  forgetRoomTurnWords,
  noteRoomTurnWords,
} from '../../../services/core/turn-power/outside-words.js';
import { initManagerNames } from '../../../services/mesh/doors/agent-update-capability.js';
import { meshDomain } from '../../../services/mesh/doors/mesh-capabilities.js';
import { meshDoorPorts } from './mesh-read-views.js';

const HOME = '/made-up/agents/juno';
const CHAT = 'made-up-chat';
const AGENT_ID = 'made-up-agent';
const identity = { agentPath: HOME, displayName: 'Juno', createdAt: '2026-12-01T00:00:00.000Z' };

/** One new value for every field the update takes; a new field has none, so its case fails. */
const VALUES: Record<string, unknown> = {
  name: 'juno-two',
  displayName: 'Juno Two',
  description: 'Counts made-up stock.',
  runtime: 'codex',
  capabilities: ['stock'],
  behavior: { responseMode: 'silent' },
  namespace: 'made-up',
  persona: 'You are a made-up counter.',
  personaEnabled: false,
  traits: { verbosity: 1, autonomy: 2, chaos: 3, creativity: 4, humor: 5, spice: 1 },
  conventions: { soul: false },
  color: '#112233',
  icon: '🤖',
  model: 'made-up-model',
  effort: 'high',
  account: 'made-up-account',
  reportsTo: null,
  readsOutsideText: true,
};
const FIELDS = Object.keys(UpdateAgentRequestSchema.shape);
/** What the card calls each field an agent may send. */
const WORDS: Record<string, string> = {
  name: 'Handle',
  displayName: 'Display name',
  description: 'Description',
  capabilities: 'Capabilities',
  behavior: 'Reply settings',
  namespace: 'Messaging group',
  persona: 'Persona',
  personaEnabled: 'Uses its persona',
  traits: 'Personality',
  conventions: 'Instruction files',
  color: 'Color',
  icon: 'Icon',
  reportsTo: 'Reports to',
  readsOutsideText: 'Reads outside text',
};
const CODES_NOTE = ' (hidden characters are shown as codes like \\u{200b})';
const GROUPS_NOTE = ' (DorkOS split the long code into groups of 8. Those spaces won’t be saved.)';
/** What an agent never changes here: `update_agent_execution` asks a person. */
const RUNS_ON = ['runtime', 'model', 'effort', 'account'];
/** What an agent is told. A marked turn below Full never changes it. */
const TOLD = ['persona', 'personaEnabled', 'traits', 'conventions'];

let approvals: ApprovalService;
let registry: CapabilityRegistry;
const update = vi.fn();
/** What each refusal the mark caused recorded. */
const rows: MarkOutcomeRow[] = [];

/** One change by the agent. */
const call = (patch: unknown, sessionId?: string) =>
  registry.invoke(
    'mesh.update_agent',
    { agentId: AGENT_ID, patch },
    {
      identity,
      ...(sessionId ? { sessionId } : {}),
      request: { clearsAgentBar: false, accountOwner: false } as never,
    }
  );

/** Send one change as the agent: `waits`, or the code it was refused with. */
async function send(patch: unknown, sessionId?: string): Promise<string> {
  try {
    await call(patch, sessionId);
    return 'ran';
  } catch (err) {
    if (err instanceof CapabilityGateRefusal) {
      return err.decision.outcome === 'approval_required' ? 'waits' : err.decision.outcome;
    }
    const { problem, code } = (err as { payload: { problem?: { code: string }; code: string } })
      .payload;
    return problem?.code ?? code;
  }
}

/** The one card waiting, as the person and as an agent read it. */
function cards() {
  return {
    person: approvals.listPending(true),
    agent: approvals.listPending(),
  };
}

beforeEach(() => {
  rows.length = 0;
  setMarkOutcomeSink((row) => rows.push(row));
  approvals = new ApprovalService(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  const meshCore = {
    get: (id: string) => ({ id, name: 'juno', runtime: 'claude-code' }),
    getProjectPath: () => HOME,
    update,
  } as unknown as MeshCore;
  registry = composeRegistry([meshDomain], {
    logger: noopLogger,
    meshDeps: { meshCore, ...meshDoorPorts },
  });
});
afterEach(() => {
  setMarkOutcomeSink(undefined);
  initManagerNames(undefined);
  forgetRoomTurnWords(CHAT);
  resetChosenTurns();
  resetLiveOutsiderTurns();
  resetPermissionGate();
  resetCapabilityTierGate();
  vi.restoreAllMocks();
  expect(update).not.toHaveBeenCalled();
});

describe('in a marked turn', () => {
  beforeEach(() => {
    void countWhileRunning(
      { forAgent: HOME },
      { outsider: true },
      (async function* () {
        await new Promise(() => undefined);
      })()
    ).next();
  });

  it.each(FIELDS)('%s waits on a card that shows it, or is refused with no card', async (field) => {
    expect(VALUES).toHaveProperty(field);
    const answer = await send({ [field]: VALUES[field] });
    if (RUNS_ON.includes(field)) expect(answer).toBe('needs_approval');
    else if (TOLD.includes(field)) expect(answer).toBe('outsider-held');
    else expect(answer).toBe('waits');
    expect(approvals.listPending()).toHaveLength(answer === 'waits' ? 1 : 0);
  });

  it('refuses a change no yes could save, or no card could show whole', async () => {
    expect(await send({ readsOutsideText: false })).toBe('person_only');
    expect(await send({ permissions: {} })).toBe('invalid_request');
    expect(approvals.listPending()).toEqual([]);
    expect(rows).toEqual([]);
  });

  it('refuses a change too long for a card by its longest field, and records it', async () => {
    const patch = { displayName: 'Juno Two', description: 'x'.repeat(16_000) };
    await expect(call(patch)).rejects.toMatchObject({
      payload: {
        problem: { code: 'invalid_request', detail: expect.stringContaining('`description`') },
      },
    });
    expect(approvals.listPending()).toEqual([]);
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'refusal', action: 'mesh.update_agent', agentPath: HOME }),
    ]);
  });
});

describe('in a room turn that answered outside words', () => {
  it.each(FIELDS.filter((field) => !RUNS_ON.includes(field)))(
    '%s waits, and the person alone reads its new value',
    async (field) => {
      noteRoomTurnWords(CHAT, true);
      expect(await send({ [field]: VALUES[field] }, CHAT)).toBe('waits');
      const { person, agent } = cards();
      expect(agent[0]).toMatchObject({ detailWithheld: true });
      expect(agent[0]).not.toHaveProperty('detail');
      const shown = person[0]!.detail!;
      const saved = (UpdateAgentRequestSchema.parse({ [field]: VALUES[field] }) as never)[field];
      const said = saved === null ? 'its default manager again' : JSON.stringify(saved);
      expect(shown).toBe(`${WORDS[field]}: ${said}`);
      expect(person[0]!.summary).toContain(`changes: "${WORDS[field]}"`);
    }
  );

  it.each([
    ['an agent by its name', 'made-up-wren', '"Wren" (id "made-up-wren")'],
    ['the owner', 'made-up-owner', 'the owner of this DorkOS (id "made-up-owner")'],
    ['an id nobody has', 'made-up-nobody', '"made-up-nobody" (DorkOS couldn’t look up the name)'],
    ['an id when the lookup fails', 'down', '"down" (DorkOS couldn’t look up the name)'],
    [
      'a name with a hidden character in it',
      'made-up-sly',
      `"Wr\\u{200b}en"${CODES_NOTE} (id "made-up-sly")`,
    ],
  ])('names who the agent would report to: %s', async (_what, reportsTo, shown) => {
    initManagerNames((id) => {
      if (id === 'down') throw new Error('made-up failure');
      if (id === 'made-up-owner') return 'owner';
      if (id === 'made-up-wren') return { agent: 'Wren' };
      return id === 'made-up-sly' ? { agent: 'Wr\u200ben' } : undefined;
    });
    noteRoomTurnWords(CHAT, true);
    expect(await send({ reportsTo }, CHAT)).toBe('waits');
    expect(cards().person[0]!.detail).toBe(`Reports to: ${shown}`);
  });

  it('puts the hidden-character note first when a value needs both notes', async () => {
    noteRoomTurnWords(CHAT, true);
    expect(await send({ description: `\u200b${'0a1b2c3d'.repeat(4)}` }, CHAT)).toBe('waits');
    const groups = Array.from({ length: 4 }, () => '0a1b2c3d').join(' ');
    expect(cards().person[0]!.detail).toBe(
      `Description: "\\u{200b}${groups}"${CODES_NOTE}${GROUPS_NOTE}`
    );
  });

  it.each([
    ['a zero-width character', 'a\u200bb', 'a\\u{200b}b'],
    ['a direction override', 'a\u202eb', 'a\\u{202e}b'],
    ['a Unicode tag', 'a\u{e0041}b', 'a\\u{e0041}b'],
    ['a control character', 'a\u0085b', 'a\\u{85}b'],
    ['a variation selector', 'a\u{e0101}b', 'a\\u{e0101}b'],
    ['a Hangul filler', 'a\u3164b', 'a\\u{3164}b'],
    ['a blank braille cell', 'a\u2800b', 'a\\u{2800}b'],
    ['an emoji style mark on a letter', 'a\ufe0fb', 'a\\u{fe0f}b'],
  ])('writes %s as its code', async (_what, value, shown) => {
    noteRoomTurnWords(CHAT, true);
    expect(await send({ description: value }, CHAT)).toBe('waits');
    expect(cards().person[0]!.detail).toBe(`Description: "${shown}"${CODES_NOTE}`);
  });

  it('writes a line break as its code, with no note', async () => {
    noteRoomTurnWords(CHAT, true);
    expect(await send({ description: 'a\nb' }, CHAT)).toBe('waits');
    expect(cards().person[0]!.detail).toBe('Description: "a\\nb"');
  });

  it('leaves an emoji as it is', async () => {
    noteRoomTurnWords(CHAT, true);
    expect(await send({ description: 'a\u2764\ufe0fb' }, CHAT)).toBe('waits');
    expect(cards().person[0]!.detail).toBe('Description: "a\u2764\ufe0fb"');
  });

  it('shows the person a long code whole, in groups, and nobody else any of it', async () => {
    const code = '0a1b2c3d'.repeat(5);
    const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => {})
    );
    noteRoomTurnWords(CHAT, true);
    expect(await send({ description: `Uses ${code}.` }, CHAT)).toBe('waits');
    const { person, agent } = cards();
    const groups = Array.from({ length: 5 }, () => '0a1b2c3d').join(' ');
    expect(person[0]!.detail).toBe(`Description: "Uses ${groups}."${GROUPS_NOTE}`);
    const elsewhere = JSON.stringify([
      person[0]!.summary,
      agent,
      rows,
      logged.map((spy) => spy.mock.calls),
      // The live card itself is addressed to the person (`approval-events.ts`).
      vi.mocked(eventFanOut.broadcast).mock.calls.filter(([event]) => event !== 'approval_pending'),
    ]);
    expect(elsewhere).not.toContain('0a1b2c3d');
  });

  it.each([
    ['a long value', 'x'.repeat(16_000)],
    ['a long code', '0a1b2c3d'.repeat(5)],
  ])('saves %s with no card, at Full', async (_what, description) => {
    noteRoomTurnWords(CHAT, true);
    noteChosenTurn(CHAT, { asks: 'never', reach: 'everything' } as never, false);
    update.mockResolvedValueOnce({ id: AGENT_ID, name: 'juno', runtime: 'claude-code' });
    await call({ description }, CHAT).catch(() => undefined);
    expect(update).toHaveBeenCalledWith(AGENT_ID, expect.objectContaining({ description }));
    expect(approvals.listPending()).toEqual([]);
    expect(rows).toEqual([]);
    update.mockClear();
  });

  it.each(RUNS_ON)('%s is refused with no card, at Full too', async (field) => {
    noteRoomTurnWords(CHAT, true);
    expect(await send({ [field]: VALUES[field] }, CHAT)).toBe('needs_approval');
    noteChosenTurn(CHAT, { asks: 'never', reach: 'everything' } as never, false);
    expect(await send({ [field]: VALUES[field] }, CHAT)).toBe('needs_approval');
    expect(approvals.listPending()).toEqual([]);
  });
});
