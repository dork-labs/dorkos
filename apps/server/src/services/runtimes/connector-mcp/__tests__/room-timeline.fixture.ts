import '../../../../__tests__/wire-member-directory.js';
import path from 'node:path';
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, onTestFinished, vi } from 'vitest';
import { agentScopedPrincipals } from '../../../../startup/agent-tool-reach/agent-scoped-principals.js';
import { agentToolsServer } from '../../../../startup/agent-tool-reach/agent-tools-port.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../../../startup/agent-tool-reach/background-call-reads.js';
import { loopbackHiddenToolNames } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import type { ConnectorRuntimePrincipalService } from '../../../connectors/principal/runtime-principal-service.js';
import { isConnectorRuntimeCapabilityId } from '../../../connectors/runtime-capability-scope.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { composeDorkOsCapabilityRegistry } from '../../../core/self-description/dorkos-registry.js';
import {
  directRoomTurnDoor,
  directRoomTurnLine,
} from '../../../rooms/__tests__/room-door.fixture.js';
import { viewerOf } from '../../../rooms/__tests__/room-viewers.js';
import { createRoomSubsystem, setRoomService } from '../../../rooms/index.js';
import { roomSessionPlace } from '../../../rooms/repo/room-turn-place.js';
import { createSessionRoomTurnRunner } from '../../../rooms/room-turn-runner.js';
import { getRunRecord } from '../../../runs/index.js';
import {
  MessageQueueStore,
  SessionEventStore,
  setMessageQueueStore,
  setSessionEventStore,
} from '../../../session/index.js';
import { peekProjector } from '../../../session/session-state-projector.js';
import { resetMessageDispatcher } from '../../../session/message-dispatcher.js';
import { setRunAgentResolver } from '../../../session/turn-port/index.js';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import { resolveToolVisibilityFor } from '../../../core/capabilities/catalog/tool-visibility.js';
import { resolveTurnRuntimeType } from '../../shared/resolve-agent-runtime-type.js';
import { agentRuntimeCallerFacts } from '../agent-runtime-server.js';
import { startConnectorRuntimeMcpListener } from '../listener.js';

const privateText = 'I have finished checking the plan.';
const publicText = 'The plan is ready.';

interface RoomFixture {
  db: Db;
  mesh: MeshCore;
  home: string;
  runtime: AgentRuntime;
  service?: ConnectorRuntimePrincipalService;
  close(): Promise<void>;
}

type NativeRoomFixture = RoomFixture & { service: ConnectorRuntimePrincipalService };

/** Install the run and room stores, including the seat birth used on the first turn. */
function openRooms(fixture: RoomFixture) {
  const { db, home, runtime } = fixture;
  onTestFinished(async () => {
    try {
      await fixture.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('DORK_HOME', path.join(home, 'test-config'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);

  setRunAgentResolver((folder) => fixture.mesh.getByPath(folder)?.id);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(runtime);
  runtimeRegistry.setDefault(runtime.type);
  const events = new SessionEventStore(db);
  setSessionEventStore(events);
  setMessageQueueStore(new MessageQueueStore(db));
  resetMessageDispatcher();
  const launch = {
    runtimes: runtimeRegistry,
    runtimeTypeOf: resolveTurnRuntimeType,
    pendingSeatBirth: (id: string) => place.pendingSeatBirth?.(id),
  };
  const {
    service: rooms,
    authors,
    store,
  } = createRoomSubsystem({
    db,
    turns: createSessionRoomTurnRunner({}, () => directRoomTurnDoor(launch)),
    runtimePrincipalCurrent: (proof) => fixture.service?.isPrincipalCurrent(proof) ?? false,
  });
  setRoomService(rooms);
  const place: ReturnType<typeof roomSessionPlace> = roomSessionPlace({
    authors,
    bindings: store.sessionLedger,
    seatBirth: store.roomSeatBirth.bind(store),
    worktrees: () => null,
  });
  const line = directRoomTurnLine(db, launch);
  line.connect(rooms);
  // Boot wires the run rule's chat-end reads (core-stores.ts); without them a seated run is refused.
  setBackgroundCalls(
    createBackgroundCalls({ db, homeOf: (agentId) => fixture.mesh.getProjectPath(agentId) })
  );
  onTestFinished(() => {
    setBackgroundCalls(undefined);
    line.dispose();
    setRunAgentResolver(undefined);
    setSessionEventStore(undefined);
    setMessageQueueStore(undefined);
    resetMessageDispatcher();
  });

  return { rooms, authors, events };
}

/** Use the same run-linked identities and tool visibility as the boot listener. */
async function roomTools(
  { db, runtime, service }: NativeRoomFixture,
  rooms: ReturnType<typeof openRooms>['rooms'],
  onAgentToolsListed?: (bearer: string) => void
) {
  const principals = agentScopedPrincipals(service);
  const registry = composeDorkOsCapabilityRegistry({ logger: noopLogger, roomDeps: { rooms } });
  const hidden = new Set(loopbackHiddenToolNames(runtime.type));
  const listener = await startConnectorRuntimeMcpListener({
    principals,
    port: 0,
    onAgentToolsListed,
    serverFactory: () => null,
    agentServerFactory: async (principal) => {
      const identity = await principals.identityFor(principal);
      if (!identity) return null;
      const visibility = await resolveToolVisibilityFor(
        identity.agentPath,
        { inactive: Boolean(identity.inactive) },
        agentRuntimeCallerFacts(principal, identity)
      );
      return agentToolsServer(
        { db, registry },
        principal,
        identity,
        new Set([...visibility.hiddenToolNames, ...hidden]),
        hidden
      );
    },
  });
  onTestFinished(() => listener.close());
  return {
    principals,
    listenerUrl: listener.url,
    agentToolsUrl: listener.agentUrl,
    isConnectorCapabilityId: isConnectorRuntimeCapabilityId,
  };
}

/** Drive the registered agent through room dispatch, using only its actual turn's MCP entry. */
export async function roomTimeline(
  fixture: NativeRoomFixture,
  prepare: (tools: ConnectorRuntimeTools) => void,
  drive: (
    text: string,
    reply: (url: string, headers: Record<string, string>) => Promise<void>
  ) => Promise<void>,
  onAgentToolsListed?: (bearer: string) => void
): Promise<void> {
  return registeredRoomTimeline(fixture, async (rooms) => {
    const tools = await roomTools(fixture, rooms, onAgentToolsListed);
    prepare(tools);
    return (text, reply) =>
      drive(text, async (url, headers) => {
        if (url !== tools.agentToolsUrl) throw new Error('Expected the fixture agent listener');
        const client = new Client({ name: 'fixture-room-member', version: '1' });
        try {
          await client.connect(
            new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
          );
          await reply(client);
        } finally {
          await client.close();
        }
      });
  });
}

type RoomScript = (text: string, reply: (client: Client) => Promise<void>) => Promise<void>;

/** Check the same public timeline and private turn through the runtime's own tool transport. */
export async function registeredRoomTimeline(
  fixture: RoomFixture,
  prepare: (rooms: ReturnType<typeof openRooms>['rooms']) => Promise<RoomScript>
): Promise<void> {
  const { home, runtime } = fixture;
  const { rooms, authors, events } = openRooms(fixture);
  const drive = await prepare(rooms);
  const human = authors.localHuman().id;
  const viewer = viewerOf(rooms, human);
  for (const addressed of [true, false]) {
    const room = rooms.createRoom(
      { kind: 'channel', title: addressed ? 'Plans' : 'Updates', members: [], agentPaths: [home] },
      viewer
    );
    const seat = authors.resolveAgent(home, 'Tool turn fixture');
    rooms.updateMembership(room.id, viewer, seat.id, addressed ? 'mention-only' : 'always');
    const timeline = () => rooms.listEntries(room.id, viewer, { limit: 50 });
    const before = timeline();
    const scripted = drive(privateText, async (client) => {
      const listed = await client.listTools();
      expect(listed.tools.map(({ name }) => name)).toContain('post_to_room');
      if (addressed) {
        const posted = await client.callTool({
          name: 'post_to_room',
          arguments: { roomId: room.id, text: publicText },
        });
        expect(posted.isError).not.toBe(true);
      }
    });
    const trigger = rooms.post(room.id, viewer, {
      authorId: human,
      text: addressed ? '@' + seat.handle + ' Is the plan ready?' : 'Planning is tomorrow.',
    });
    // Even a failing script must let the room finish before the fixture closes its database.
    const results = await Promise.allSettled([scripted, rooms.triggersIdle()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    expect(trigger.mentions).toEqual(addressed ? [seat.id] : []);
    const bindings = rooms.listRoomSessions(room.id, viewer);
    expect(bindings).toEqual([expect.objectContaining({ authorId: seat.id })]);
    const { sessionId } = bindings[0]!;
    const turn = events.readAll(sessionId);
    expect(turn.filter(({ type }) => type === 'turn_start')).toEqual([
      expect.objectContaining({
        roomMessage: expect.objectContaining({ roomId: room.id, entryId: trigger.id }),
      }),
    ]);
    expect(turn.filter(({ type }) => type === 'turn_end')).toHaveLength(1);
    // The room can settle before the dispatcher records the run ending.
    await expect
      .poll(() => getRunRecord()?.store.shownRunsOf(sessionId), { timeout: 5000 })
      .toMatchObject({
        open: [],
        lastEnded: { ending: 'completed', runtime: runtime.type },
      });
    expect(turn.some((event) => event.type === 'error')).toBe(false);
    // Claude retains narration in the session stream and only turn boundaries in SQLite.
    const stream = runtime.type === 'claude-code' ? peekProjector(sessionId)!.replayFrom(0) : turn;
    expect(JSON.stringify(stream.filter(({ type }) => type === 'text_delta'))).toContain(
      privateText
    );

    const after = timeline();
    expect(JSON.stringify(after)).not.toContain(privateText);
    expect(after.find(({ id }) => id === trigger.id)?.reactions).toEqual([]);
    expect(after.filter(({ id }) => id !== trigger.id)).toEqual(
      addressed
        ? [
            ...before,
            expect.objectContaining({
              kind: 'post',
              authorId: seat.id,
              sessionId,
              cascadeRoot: trigger.id,
              body: expect.objectContaining({ text: publicText, answersEntryId: trigger.id }),
            }),
          ]
        : before
    );
  }
}
