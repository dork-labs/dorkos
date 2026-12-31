/**
 * A room read passes on the sources of what it returned (spec `fewer-asks` §8.2.1): a team-only
 * room passes on nothing for the team's own words and, for a post written from a chat that read
 * outside words, that chat's sources, judged against the trusted list. A room with anyone outside
 * the team, or an archived one, is judged as before. Through the real `rooms` capabilities over the
 * real rooms service; only the owner-made answer and the trusted list stand in.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { composeRegistry, type CapabilityRegistry } from '../../core/capabilities/index.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import {
  markRunningTurnOutsider,
  marksOf,
  noteEntryHeldToDefault,
  recordTurnLevels,
} from '../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../core/turn-power/full-autonomy.js';
import {
  everSourcesOf,
  resetLiveOutsiderTurns,
} from '../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../core/turn-power/carried-sources.js';
import { setTrustedSourcesPort } from '../../core/turn-power/mark-record/trusted-sources.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { resetPostChainOrigins } from '../limits/chain-origin.js';
import { roomsDomain } from '../room-capabilities.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  type RoomHarness,
  viewerOf,
} from './room-test-harness.js';

const agents = agentLookupFor({
  '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'mention-only' },
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});

const ANA: AgentIdentity = {
  agentPath: '/agents/ana',
  displayName: 'Ana',
  createdAt: '2026-11-17T12:00:00.000Z',
};

const LINEAR: TrustedSource = {
  kind: 'connection',
  connectionId: 'conn-team',
  id: 'ts_aaaaaaaa01',
  addedAt: '2026-12-21T12:00:00.000Z',
};
const linearRead = { kind: 'connector', connectionId: 'conn-team', toolkit: 'linear' } as const;
const webRead = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;

let counter = 0;
const fresh = () => `room-read-sources-${(counter += 1)}`;

/** Run one turn in a chat set to Full autonomy, so its level is recorded. */
async function ranAtFull(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

describe('a room read passes on the sources of what it returned (fewer-asks §8.2.1)', () => {
  let harness: RoomHarness;
  let registry: CapabilityRegistry;
  let roomId: string;
  /** Agents the owner made, by id; everyone else is outside the team. */
  let ownerMade: Set<string>;

  beforeEach(() => {
    resetChosenTurns();
    resetLiveOutsiderTurns();
    resetCarriedSources();
    resetPostChainOrigins();
    ownerMade = new Set(['/agents/ana', '/agents/bo']);
    setTrustedSourcesPort({
      appOf: () => undefined,
      unaskedWritesIn: () => false,
      list: () => [LINEAR],
      ownerMadeAt: (path) => path === ANA.agentPath,
    });
    harness = createRoomHarness({
      agents,
      runner: scriptedRunner(() => null),
      isOwnerMadeAgent: (agentId) => ownerMade.has(agentId),
    });
    registry = composeRegistry([roomsDomain], {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      roomDeps: { rooms: harness.service },
    });
    roomId = harness.service.createRoom(
      {
        kind: 'channel',
        title: 'Garden club',
        members: [],
        agentPaths: ['/agents/ana', '/agents/bo'],
      },
      harness.viewer
    ).id;
  });

  afterEach(() => {
    setTrustedSourcesPort(undefined);
    resetChosenTurns();
    resetLiveOutsiderTurns();
    resetCarriedSources();
    resetPostChainOrigins();
  });

  const bo = () => harness.authors.resolveAgent('/agents/bo', 'Bo').id;

  /** Bo posts from a chat whose turn read `sources` first. */
  async function boPostsFrom(text: string, ...sources: (typeof linearRead | typeof webRead)[]) {
    const chat = fresh();
    await ranAtFull(chat);
    for (const source of sources) markRunningTurnOutsider(chat, '/agents/bo', source);
    harness.service.postFromTool(roomId, viewerOf(harness.service, bo()), {
      authorId: bo(),
      text,
      callerSessionId: chat,
      callerAgentVerified: true,
    });
  }

  /** Ana reads the room's history from a fresh chat; whether her turn ended up marked. */
  async function anaReads(tool = 'rooms.read_history', input: object = { roomId, limit: 20 }) {
    const chat = fresh();
    await ranAtFull(chat);
    await registry.invoke(tool, input, {
      identity: ANA,
      sessionId: chat,
      mcpServer: 'in-session',
      retryChannel: 'mcp-argument',
    });
    return { chat, marked: marksOf(chat, ANA.agentPath).outsider === true };
  }

  it('a team-only room of the team’s own words passes on nothing', async () => {
    await boPostsFrom('Beans in May.');
    const { chat, marked } = await anaReads();
    expect(marked).toBe(false);
    expect(everSourcesOf(chat)).toEqual([]);
  });

  it('a post from a chat that read only a trusted source leaves the reader unmarked, and kept', async () => {
    await boPostsFrom('The ticket says beans in May.', linearRead);
    const { chat, marked } = await anaReads();
    expect(marked).toBe(false);
    expect(everSourcesOf(chat)).toContainEqual(
      expect.objectContaining({ kind: 'connector', connectionId: 'conn-team' })
    );
  });

  it('a post from a chat that read a web page passes on the web page, which marks', async () => {
    await boPostsFrom('A page says beans in May.', webRead);
    const { chat, marked } = await anaReads();
    expect(marked).toBe(true);
    expect(everSourcesOf(chat)).toContainEqual(
      expect.objectContaining({ kind: 'web', host: 'example.com' })
    );
  });

  it('a post whose writers were not kept, as after a restart, passes on unknown', async () => {
    await boPostsFrom('The ticket says beans in May.', linearRead);
    resetPostChainOrigins();
    const { chat, marked } = await anaReads();
    expect(marked).toBe(true);
    expect(everSourcesOf(chat)).toContainEqual(expect.objectContaining({ kind: 'unknown' }));
  });

  it('a post held for who was calling passes on the room’s source, whatever its writer read', async () => {
    await boPostsFrom('The ticket says beans in May.', linearRead);
    const posted = harness.store.listEntries(roomId, { limit: 50 }).at(-1)!;
    noteEntryHeldToDefault(posted.id);
    const { chat, marked } = await anaReads();
    expect(marked).toBe(true);
    expect(everSourcesOf(chat)).toContainEqual(expect.objectContaining({ kind: 'room' }));
  });

  it('a room with an agent the owner did not make is judged as before: its stranger source', async () => {
    ownerMade.delete('/agents/bo');
    await boPostsFrom('The ticket says beans in May.', linearRead);
    const { chat, marked } = await anaReads();
    expect(marked).toBe(true);
    expect(everSourcesOf(chat)).toContainEqual(expect.objectContaining({ kind: 'room' }));
  });

  it('a post by an agent the owner did not make, who has since left, passes on the room’s source', async () => {
    ownerMade.delete('/agents/bo');
    await boPostsFrom('Beans in May.');
    // Bo leaves: everyone still in the room is the team, but the post is still Bo's words.
    harness.service.removeMember(roomId, harness.viewer, bo());
    const { chat, marked } = await anaReads();
    expect(marked).toBe(true);
    expect(everSourcesOf(chat)).toEqual([expect.objectContaining({ kind: 'room' })]);
  });

  it('a post by an agent the owner made, who has since left, passes on nothing', async () => {
    await boPostsFrom('Beans in May.');
    harness.service.removeMember(roomId, harness.viewer, bo());
    const { chat, marked } = await anaReads();
    expect(marked).toBe(false);
    expect(everSourcesOf(chat)).toEqual([]);
  });

  it('an archived team-only room is judged as before, since nobody kept who was in it', async () => {
    await boPostsFrom('The ticket says beans in May.', linearRead);
    harness.service.updateRoom(roomId, harness.viewer, { archived: true });
    const { marked } = await anaReads('rooms.search_member_rooms', { query: 'beans', limit: 20 });
    expect(marked).toBe(true);
  });

  it('a search across rooms judges each hit by its own room', async () => {
    await boPostsFrom('The ticket says beans in May.', linearRead);
    const clean = await anaReads('rooms.search_member_rooms', { query: 'beans', limit: 20 });
    expect(clean.marked).toBe(false);
    // The same words in a room with a stranger on a bridged chat.
    const other = harness.service.createRoom(
      { kind: 'channel', title: 'Seed swap', members: [], agentPaths: ['/agents/ana'] },
      harness.viewer
    ).id;
    const river = harness.authors.resolveExternal({
      platformType: 'telegram',
      instanceId: 'bot-example',
      platformUserId: 'platform-person-7',
      displayName: 'River',
    });
    harness.service.addMember(other, harness.viewer, { authorId: river.id });
    harness.service.post(other, viewerOf(harness.service, river.id), {
      authorId: river.id,
      text: 'Beans for trade.',
    });
    const mixed = await anaReads('rooms.search_member_rooms', { query: 'beans', limit: 20 });
    expect(mixed.marked).toBe(true);
    expect(everSourcesOf(mixed.chat)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'connector', connectionId: 'conn-team' }),
        expect.objectContaining({ kind: 'room' }),
      ])
    );
  });
});
