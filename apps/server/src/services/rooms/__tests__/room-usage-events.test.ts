/**
 * The anonymous room usage events (DOR-5002): `room_created` for a new channel,
 * carrying only its rough size, and `message_sent` for a person's or an
 * agent's post, carrying only who posted it and whether a file rode along. A
 * direct message is a chat, not a room, and a moment is never a message.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import type { RoomMoment } from '@dorkos/shared/room-schemas';
import type { AuthorRegistry } from '../author-registry.js';
import type { RoomService } from '../room-service.js';
import { setProductEventSink } from '../../../lib/telemetry-events/product-events.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomSpec,
  scriptedRunner,
  viewerOf,
} from './room-test-harness.js';

const ANA = '/agents/ana';
const BO = '/agents/bo';

const agents = agentLookupFor({
  [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'silent' },
  [BO]: { name: 'bo', displayName: 'Bo', responseMode: 'silent' },
});

describe('room usage events', () => {
  let service: RoomService;
  let authors: AuthorRegistry;
  let human: string;
  let viewer: ReturnType<typeof createRoomHarness>['viewer'];
  let events: TelemetryEventInput[];

  beforeEach(() => {
    // Agents that never say anything, so no reply can add a post of its own.
    ({ service, authors, human, viewer } = createRoomHarness({
      agents,
      runner: scriptedRunner(() => null),
    }));
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(async () => {
    await service.triggersIdle();
    setProductEventSink(null);
  });

  const named = (event: string) => events.filter((e) => e.event === event);

  describe('room_created', () => {
    it('reports a new channel with its member count bucketed', () => {
      // The person plus two agents: three members.
      service.createRoom(roomSpec('channel', 'Launch', [ANA, BO]), viewer);

      expect(named('room_created')).toEqual([
        { event: 'room_created', properties: { members: '2-5' } },
      ]);
    });

    it('sends nothing for a direct message', () => {
      service.createRoom(roomSpec('dm', 'Ana', [ANA]), viewer);

      expect(named('room_created')).toEqual([]);
    });
  });

  describe('message_sent', () => {
    it('reports a person’s post from the app, with no file', () => {
      const room = service.createRoom(roomSpec('channel', 'Notes'), viewer);
      events.length = 0;

      service.post(room.id, viewer, { authorId: human, text: 'morning' });

      expect(named('message_sent')).toEqual([
        { event: 'message_sent', properties: { surface: 'app', hasAttachment: false } },
      ]);
    });

    it('reports an agent’s post as the agent surface', () => {
      const room = service.createRoom(roomSpec('channel', 'Build', [ANA]), viewer);
      const ana = authors.resolveAgent(ANA, 'Ana').id;
      events.length = 0;

      service.post(room.id, viewerOf(service, ana), { authorId: ana, text: 'the build is green' });

      expect(named('message_sent')).toEqual([
        { event: 'message_sent', properties: { surface: 'agent', hasAttachment: false } },
      ]);
    });

    it('sends nothing for a moment, whether the room or an agent marks it', () => {
      const room = service.createRoom(roomSpec('channel', 'Milestones', [ANA]), viewer);
      const ana = authors.resolveAgent(ANA, 'Ana').id;
      events.length = 0;

      const joined: RoomMoment = {
        kind: 'joined_team',
        source: { kind: 'agent', ref: ANA, observedAt: '2026-08-08T09:00:00.000Z' },
        mintedByAgentRef: null,
      };
      service.postMoment(room.id, { text: 'Ana joined your team', moment: joined });
      // An agent-minted moment goes through the same write as an ordinary post.
      service.postMoment(room.id, {
        authorId: ana,
        text: 'that was our hundredth session',
        moment: {
          kind: 'agent_minted',
          source: { kind: 'session', ref: '01JZSESSION', observedAt: '2026-08-08T09:00:00.000Z' },
          mintedByAgentRef: 'ana-ref',
        },
      });

      expect(named('message_sent')).toEqual([]);
    });
  });
});
