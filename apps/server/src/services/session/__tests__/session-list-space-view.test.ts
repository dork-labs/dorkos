/**
 * What the session-list stream reads from the space side (spec
 * `computer-side-starts-alone` §5.12): who may hear about a session, and a
 * folder's project. Before the view is handed over the stream is fail-closed:
 * the operator alone hears, and no project is guessed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { CallerPrincipal } from '../../../lib/caller-principal.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../record/audit/session-visibility.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata } from '@dorkos/db';
import { setSessionAgentSources } from '../../core/agent-identity/session-agent.js';
import { wireSessionListSpaceView } from '../../../startup/space-views.js';
import {
  sessionListAgentOf,
  sessionListAudience,
  sessionListProjectOf,
  setSessionListSpaceView,
} from '../catalog/session-list-space-view.js';

const OPERATOR: CallerPrincipal = { kind: 'operator' };
const PROGRAM: CallerPrincipal = { kind: 'program', userId: 'user-1', keyId: 'key-1' };
const AGENT: CallerPrincipal = { kind: 'agent' };
const RELAYED: CallerPrincipal = { kind: 'relayed' };
const BRIDGED: CallerPrincipal = { kind: 'bridged', platform: 'slack', platformUserId: 'u-1' };
const EVERYONE = [OPERATOR, PROGRAM, AGENT, RELAYED, BRIDGED];
const AGENT_WORK = 'session-agent-work';

afterEach(() => {
  setSessionListSpaceView(undefined);
  setSessionAgentSources(undefined);
  resetSessionVisibility();
});

describe('the session-list space view', () => {
  it('lets the operator alone hear about any session before it is handed over', () => {
    // Agent work every member may read: the handed-over rule would let an agent hear it.
    initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
    const audience = sessionListAudience(AGENT_WORK);
    expect(audience(OPERATOR)).toBe(true);
    for (const principal of [PROGRAM, AGENT, RELAYED, BRIDGED]) {
      expect(audience(principal), principal.kind).toBe(false);
    }
  });

  it('guesses no project and no agent before it is handed over', () => {
    expect(sessionListProjectOf('/work/alpha')).toBeUndefined();
    expect(sessionListAgentOf(AGENT_WORK)).toBeNull();
  });

  it('answers as the space side once handed over, and fails closed again when cleared', () => {
    setSessionListSpaceView({
      audience: () => () => true,
      projectOf: (cwd) => (cwd === '/work/alpha' ? { root: '/work/alpha', name: 'alpha' } : null),
      agentOf: () => null,
    });
    expect(sessionListAudience(AGENT_WORK)(PROGRAM)).toBe(true);
    expect(sessionListProjectOf('/work/alpha')).toEqual({ root: '/work/alpha', name: 'alpha' });
    expect(sessionListProjectOf('/work/plain')).toBeNull();

    setSessionListSpaceView(undefined);
    expect(sessionListAudience(AGENT_WORK)(PROGRAM)).toBe(false);
    expect(sessionListAudience(AGENT_WORK)(OPERATOR)).toBe(true);
  });

  it('hands over the agent recorded for a chat', () => {
    const db = createTestDb();
    db.insert(sessionMetadata)
      .values({ sessionId: AGENT_WORK, agentPath: '/agents/ana', createdAt: '2026-12-28' })
      .run();
    setSessionAgentSources({ liveCwd: () => undefined, db });
    wireSessionListSpaceView();
    expect(sessionListAgentOf(AGENT_WORK)).toBe('/agents/ana');
    expect(sessionListAgentOf('own-chat')).toBeNull();
  });

  it('hands over every person, about every chat, and nobody else (DOR-4986)', () => {
    // Every caller that is not an agent reads as the owner, who reads every chat;
    // the stream admits only people, and the rule stays closed to anyone else.
    initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'participants'] as const)));
    wireSessionListSpaceView();
    for (const principal of EVERYONE) {
      expect(sessionListAudience('own-chat')(principal), principal.kind).toBe(
        principal.kind === 'operator' || principal.kind === 'program'
      );
    }
  });
});
