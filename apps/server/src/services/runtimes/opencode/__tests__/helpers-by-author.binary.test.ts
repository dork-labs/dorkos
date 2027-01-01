/**
 * @vitest-environment node
 *
 * Who may start an OpenCode helper from a room or a direct message, from the post that starts the
 * turn to the pinned OpenCode. Only the model is a stand-in, on this computer.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import { entryMarksOf } from '../../../core/turn-power/turn-levels.js';
import { createAdapter } from '../../../relay/adapter-factory.js';
import { wordsAreUntrusted } from '../../../relay/platform-identity.js';
import {
  installRelayPort,
  uninstallRelayPort,
} from '../../../relay/__tests__/relay-port-harness.js';
import { createSessionRoomTurnRunner } from '../../../rooms/room-turn-runner.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  viewerOf,
  type ScriptedTurnRunner,
} from '../../../rooms/__tests__/room-test-harness.js';
import {
  ANA,
  BO,
  REAL_ROOT,
  useRealRoomTurnDoor,
} from '../../../rooms/__tests__/room-real-door.fixture.js';
import {
  ASK,
  binary,
  cleanups,
  forgetAsked,
  helperRan,
  modelRead,
  startPinnedOpenCode,
} from './helper-turns.fixtures.js';

/** Agents that ask first: at Full, everyone's helpers are on. */
const ASKS = { defaultTrustStop: 'ask' };
const ON = true;
const OFF = false;

describe('a room post', () => {
  const world = useRealRoomTurnDoor();

  it.skipIf(!binary)(
    'starts helpers by who wrote it',
    async ({ signal }) => {
      const { settled } = await startPinnedOpenCode({
        signal,
        under: REAL_ROOT,
        db: () => world.db,
        runtimes: ASKS,
      });
      const runner: ScriptedTurnRunner = Object.assign(
        createSessionRoomTurnRunner({ waitMs: () => 40_000, ceilingMs: () => 40_000 }),
        { turns: [], interrupted: [] },
        roomVoice()
      );
      const h = createRoomHarness({
        db: world.db,
        agents: agentLookupFor({
          [ANA.home]: { id: ANA.id, name: 'ana', displayName: 'Ana' },
          [BO.home]: { id: BO.id, name: 'bo', displayName: 'Bo' },
        }),
        runner,
        record: world.record,
      });
      const bo = h.authors.resolveAgent(BO.home, 'bo').id;
      /** Whether Bo's next post carries words from outside. */
      let marked = false;
      /** Whether each of Bo's posts was kept with that mark. */
      const kept: boolean[] = [];
      // Bo's own turn only posts: an agent's post wakes another agent from inside a turn.
      const run = runner.run.bind(runner);
      runner.run = async (request) => {
        if (request.agentPath !== BO.home) return run(request);
        const { id } = h.service.postFromTool(request.room.id, viewerOf(h.service, bo), {
          authorId: bo,
          text: `@ana ${ASK}`,
          ...(marked ? { carriesOutsider: true as const } : {}),
        });
        kept.push(entryMarksOf(id, request.room.id)?.outsider === true);
        return { text: null, sessionId: request.sessionId ?? randomUUID() };
      };
      const river = h.authors.resolveExternal({
        platformType: 'telegram',
        instanceId: 'bot-example',
        platformUserId: 'person-7',
        displayName: 'River',
      }).id;

      /** Post in a new room, and say whether the turn it started ran a helper. */
      async function posted(
        who: string,
        authorId: string,
        words = `@ana ${ASK}`
      ): Promise<boolean> {
        const room = h.service.createRoom(
          { kind: 'channel', title: who, members: [], agentPaths: [ANA.home, BO.home] },
          h.viewer
        );
        if (authorId === river) h.service.addMember(room.id, h.viewer, { authorId });
        forgetAsked();
        settled.clear();
        h.service.post(room.id, viewerOf(h.service, authorId), { authorId, text: words });
        await vi.waitFor(
          async () => {
            await world.record.worker.runOnce();
            expect([...settled.values()], who).toEqual(['ok']);
          },
          { timeout: 20_000, interval: 50 }
        );
        expect(modelRead(ASK), who).toBe(true);
        return helperRan();
      }

      const askBo = '@bo please ask ana';
      const seen: Record<string, boolean> = {
        owner: await posted('owner', h.human),
        'our own agent': await posted('our own agent', h.human, askBo),
      };
      marked = true;
      seen['our own agent, marked'] = await posted('our own agent, marked', h.human, askBo);
      seen['someone on a linked chat'] = await posted('someone on a linked chat', river);
      expect(seen).toEqual({
        owner: ON,
        'our own agent': ON,
        'our own agent, marked': ON,
        'someone on a linked chat': OFF,
      });
      expect(kept).toEqual([false, true]);
    },
    150_000
  );
});

describe('a direct message from a chat app', () => {
  afterEach(() => uninstallRelayPort());

  it.skipIf(!binary)(
    'starts helpers by who wrote it',
    async ({ signal }) => {
      const port = await installRelayPort();
      port.standAgent(ANA.home, ANA.id);
      const { runtime, settled } = await startPinnedOpenCode({
        signal,
        under: REAL_ROOT,
        db: () => port.db,
        runtimes: ASKS,
      });
      const adapter = (await createAdapter(
        { id: 'claude-code', type: 'claude-code', enabled: true, builtin: true, config: {} },
        {
          agentRuntimes: new Map([['opencode', runtime]]),
          traceStore: { insertSpan: vi.fn(), updateSpan: vi.fn() },
          approvalAuthorizer: () => true,
        } as never,
        '/tmp/adapters.json'
      ))!;
      await adapter.start({
        publish: vi.fn().mockResolvedValue({ messageId: 'r-1', deliveredTo: 1 }),
        onSignal: vi.fn().mockReturnValue(() => {}),
        subscribe: vi.fn().mockReturnValue(() => {}),
      } as never);
      cleanups.push(() => adapter.stop());

      /** Deliver a direct message, and say whether its turn ran a helper. */
      async function delivered(fromId: string): Promise<boolean> {
        const chat = randomUUID();
        const words = { content: ASK, platformData: { chatType: 'private', fromId } };
        forgetAsked();
        settled.clear();
        const envelope = {
          id: `msg-${chat}`,
          subject: `relay.agent.opencode.${chat}`,
          from: 'relay.human.telegram.bot-example.private-chat',
          replyTo: `relay.inbox.query.${chat}`,
          budget: {
            hopCount: 1,
            maxHops: 5,
            ancestorChain: [],
            ttl: Date.now() + 60_000,
            callBudgetRemaining: 10,
          },
          createdAt: new Date().toISOString(),
          payload: {
            ...words,
            cwd: ANA.home,
            forAgent: ANA.home,
            // As the connection's own router decides it.
            __untrustedWords: wordsAreUntrusted(words, undefined, ['owner-phone']),
            __bindingPermissions: { permissionMode: 'default' },
          },
        } as RelayEnvelope;
        const result = await adapter.deliver(envelope.subject, envelope, {
          agent: { directory: ANA.home, runtime: 'opencode' },
        });
        expect(result, fromId).toMatchObject({ success: true });
        await vi.waitFor(() => expect([...settled.values()], fromId).toEqual(['ok']), 20_000);
        expect(modelRead(ASK), fromId).toBe(true);
        return helperRan();
      }

      expect({
        'an approver': await delivered('owner-phone'),
        'someone not on the list': await delivered('somebody-else'),
      }).toEqual({ 'an approver': ON, 'someone not on the list': OFF });
    },
    150_000
  );
});
