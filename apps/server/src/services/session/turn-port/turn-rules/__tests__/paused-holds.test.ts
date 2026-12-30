/**
 * A rules object's `paused` can only hold (spec `computer-side-starts-alone`
 * C17, Security condition 7): it is filled from this computer's pause set,
 * which only the space fills, and nothing makes an object read un-paused while
 * the pause is in force.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TURN_RULES_LABEL, TurnRulesSchema, type TurnRules } from '@dorkos/shared/turn-rules';
import { fillPauseSet, pauseHere, resumeHere } from '../../pause/pause-set.js';
import { holdTurnRulesForRun, resetTurnRules, turnRulesOf } from '../holder.js';

const HOME = '/projects/scout';
const ENTRY = {
  agentId: '01SCOUTAGENTULID0000000000',
  name: 'Scout',
  pausedAt: '2026-12-01T09:00:00.000Z',
  home: HOME,
};
const LEASE = 60_000;

/** A valid rules object for Scout's chat, as the space side builds one. */
function rules(over: Partial<TurnRules> = {}): TurnRules {
  return TurnRulesSchema.parse({
    label: TURN_RULES_LABEL,
    version: 1,
    computerId: 'computer-made-up',
    agentId: HOME,
    runId: 'run-made-up',
    sessionId: 'chat-made-up',
    level: null,
    ownBounds: null,
    tier: 'owner',
    marks: { outsider: false, teammate: [] },
    outsideText: { note: false, letThrough: false, chatRead: false },
    tools: { built: true, hidden: [], held: [], blockedAreas: [], blockedNote: '' },
    chosenFull: false,
    unattended: false,
    areas: {},
    protectedPaths: [],
    roots: [],
    readFolders: [],
    heldFolders: [],
    nativeAllow: [],
    repoConsent: { allowed: [], refused: [] },
    toolsVersion: null,
    notAfter: Date.now() + LEASE,
    mayRunGit: true,
    desk: null,
    devLinks: [],
    trustedPackagePaths: [],
    enabledExtensions: [],
    ...over,
  });
}

afterEach(() => {
  fillPauseSet([]);
  resetTurnRules();
});

describe('TurnRules.paused, from the pause set', () => {
  it('a pause-set entry sets `paused` on the agent’s object, and on no other agent’s', () => {
    fillPauseSet([ENTRY]);
    const release = holdTurnRulesForRun(rules(), LEASE);
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(true);
    expect(Object.isFrozen(turnRulesOf('chat-made-up', 'run-made-up'))).toBe(true);
    release.ended();
    // A linked computer's object names its agent by id, as its home signed it.
    const linked = holdTurnRulesForRun(rules({ agentId: ENTRY.agentId }), LEASE);
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(true);
    linked.ended();
    const other = holdTurnRulesForRun(
      rules({ agentId: '/projects/other', sessionId: 'chat-other' }),
      LEASE
    );
    expect(turnRulesOf('chat-other', 'run-made-up')?.paused).toBeFalsy();
    other.ended();
  });

  it('nothing makes the object un-paused while the pause is in force', async () => {
    const release = holdTurnRulesForRun(rules(), LEASE);
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBeFalsy();
    // The space pauses mid-run: the object the runtime reads next holds.
    await pauseHere(ENTRY, [], { holds: () => false, stop: () => undefined });
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(true);
    // A replacement built with `paused: false` still reads paused.
    release.ended();
    const replaced = holdTurnRulesForRun(rules({ version: 2, paused: false }), LEASE);
    const read = turnRulesOf('chat-made-up', 'run-made-up')!;
    expect(read.paused).toBe(true);
    // The object handed out cannot be changed back.
    expect(() => Object.assign(read, { paused: false })).toThrow();
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(true);
    // Only the space lifting the pause clears it.
    resumeHere(ENTRY.agentId);
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(false);
    replaced.ended();
  });

  it('an object the space built paused stays paused with nothing in the set', () => {
    const release = holdTurnRulesForRun(rules({ paused: true }), LEASE);
    expect(turnRulesOf('chat-made-up', 'run-made-up')?.paused).toBe(true);
    release.ended();
  });
});
