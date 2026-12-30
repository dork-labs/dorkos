/**
 * The Approve/Deny card a room-bound Ask sends into a bridged chat (spec
 * `ask-entitlement` §5.2).
 *
 * Driven through the REAL projector registry rather than by calling the
 * delivery's handler directly: `onProjectorInteractionChange` is the seam this
 * whole feature hangs off, and a test that called the private handler would be
 * downstream of the subscription — which is exactly the wiring an operator
 * depends on and the part a refactor drops.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { BridgedAskDelivery, type BridgedAskDeliveryDeps } from '../ask-card.js';
import type { Bridge } from '../bridge-store.js';
import { subjectWhileBound } from '../bound-subject.js';
import {
  disposeProjector,
  getOrCreateProjector,
  type RawSessionEvent,
} from '../../../session/session-state-projector.js';

const ROOM_SESSION = 'ask-card-room-session';
const LONE_SESSION = 'ask-card-lone-session';
const TIMEOUT_MS = 10 * 60 * 1000;
const ROOM_ID = 'room_ops';
const AGENT_AUTHOR = 'author-ana';
const APPROVER_AUTHOR = 'author-miguel';

/** The approver's stored natural key, in the shape `AuthorRegistry` mints. */
const APPROVER_KEY = 'platform:telegram:tg-main:145223';
/** The same person, reached through a different bot entirely. */
const OTHER_BOT_KEY = 'platform:slack:slack-acme:145223';
/** Somebody on the roster who is not on the allowlist. */
const STRANGER_KEY = 'platform:telegram:tg-main:999999';

/** The chat's binding, bridged to the room. */
const BOUND = { bridge: 'room', roomId: ROOM_ID, adapterId: 'tg-main', chatId: '145223' };

/**
 * A live bridge on a private Telegram chat.
 *
 * @param overrides - What this case varies.
 */
function bridgeOn(overrides: Partial<Bridge> = {}): Bridge {
  return {
    roomId: ROOM_ID,
    adapterId: 'tg-main',
    chatId: '145223',
    channelType: null,
    platformChatType: 'private',
    bindingId: 'binding-ana',
    visibility: null,
    visibilityCheckedAt: null,
    platformTitle: null,
    deliverNotices: true,
    lastDeliveredSeq: 0,
    lastActivityAt: null,
    createdAt: '2026-08-19T00:00:00.000Z',
    archivedAt: null,
    ...overrides,
  };
}

/** What one case wants the world to look like. */
interface World {
  bridge?: Bridge | null;
  members?: { authorId: string }[];
  keys?: Record<string, string>;
  approvers?: unknown;
  subject?: string | null;
  /** The chat's binding as the server reads it; `null` when it was deleted. Omitted: bound. */
  binding?: { bridge: string; roomId: string | null; adapterId: string; chatId: string } | null;
}

let publish: ReturnType<typeof vi.fn>;
let delivery: BridgedAskDelivery;

/**
 * Build and start a delivery over one world.
 *
 * @param world - What this case varies from the eligible default: a live
 *   private bridge, one allowlisted approver on the roster, and a subject.
 */
function startDelivery(world: World = {}): void {
  const bridge = world.bridge === undefined ? bridgeOn() : world.bridge;
  const members = world.members ?? [{ authorId: AGENT_AUTHOR }, { authorId: APPROVER_AUTHOR }];
  const keys = world.keys ?? { [AGENT_AUTHOR]: '/agents/ana', [APPROVER_AUTHOR]: APPROVER_KEY };
  const deps: BridgedAskDeliveryDeps = {
    bindings: {
      bindingForSession: (sessionId) =>
        sessionId === ROOM_SESSION ? { roomId: ROOM_ID, authorId: AGENT_AUTHOR } : undefined,
    },
    bridges: { findBridgeByRoom: () => bridge },
    members: { listMembers: () => members },
    authors: { getById: (id) => (keys[id] ? { naturalKey: keys[id] } : null) },
    approverAllowlistFor: () => (world.approvers === undefined ? ['145223'] : world.approvers),
    resolveSubject: subjectWhileBound(
      () => (world.subject === undefined ? 'relay.human.telegram.tg-main.145223' : world.subject),
      { getById: () => (world.binding === undefined ? BOUND : (world.binding ?? undefined)) }
    ),
    publisher: { publish: publish as never },
  };
  delivery = new BridgedAskDelivery(deps);
  delivery.start();
}

/**
 * Park a session on an interaction, as a runtime does.
 *
 * @param sessionId - The session to park.
 * @param event - The raw projector event.
 */
function park(sessionId: string, event: Record<string, unknown>): void {
  getOrCreateProjector(sessionId, '/work/alpha').ingest(event as unknown as RawSessionEvent);
}

/** A tool-approval prompt, the one kind that produces a card. */
function approvalEvent(id = 'tc-1'): Record<string, unknown> {
  return {
    type: 'approval_required',
    id,
    startedAt: Date.now(),
    remainingMs: TIMEOUT_MS,
    timeoutMs: TIMEOUT_MS,
    toolName: 'Bash',
    input: JSON.stringify({ command: 'rm -rf /work/alpha/build' }),
    hasSuggestions: false,
  };
}

beforeEach(() => {
  publish = vi.fn(async () => ({
    messageId: 'm-1',
    deliveredTo: 1,
    adapterResult: { success: true },
  }));
});

afterEach(() => {
  delivery.stop();
  disposeProjector(ROOM_SESSION);
  disposeProjector(LONE_SESSION);
  vi.restoreAllMocks();
});

describe('BridgedAskDelivery', () => {
  it('sends one approval card, on the chat’s subject, with an initiate principal', async () => {
    startDelivery();

    park(ROOM_SESSION, approvalEvent());
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

    const [subject, payload, options] = publish.mock.calls[0] as [
      string,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(subject).toBe('relay.human.telegram.tg-main.145223');
    expect(payload).toMatchObject({
      type: 'approval_required',
      data: {
        // The interaction's OWN id — the same value an `approve` answer passes to
        // `approveTool`, so the click round-trips to one place.
        toolCallId: 'tc-1',
        toolName: 'Bash',
        ccaSessionKey: ROOM_SESSION,
        agentId: AGENT_AUTHOR,
      },
    });
    expect(
      options.from,
      'an Ask card is DorkOS starting a message, so it must claim initiate'
    ).toBe('relay.bridge.initiate.tg-main.145223');
    expect(options.serverBridgePrincipal).toBe(true);
  });

  it('carries what the card needs to show the request and its notes', async () => {
    startDelivery();

    park(ROOM_SESSION, {
      ...approvalEvent(),
      inputComplete: true,
      description: 'Clear the build folder',
      decisionReason: 'Needs a yes',
    });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

    const [, payload] = publish.mock.calls[0] as [string, { data: Record<string, unknown> }];
    expect(payload.data).toMatchObject({
      inputComplete: true,
      description: 'Clear the build folder',
      decisionReason: 'Needs a yes',
    });
  });

  it('leaves inputComplete off when the runtime did not set it', async () => {
    startDelivery();

    park(ROOM_SESSION, approvalEvent());
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

    const [, payload] = publish.mock.calls[0] as [string, { data: Record<string, unknown> }];
    expect(payload.data).not.toHaveProperty('inputComplete');
  });

  const questionEvent = {
    type: 'question_prompt',
    id: 'q-1',
    startedAt: Date.now(),
    remainingMs: TIMEOUT_MS,
    timeoutMs: TIMEOUT_MS,
    questions: [{ question: 'Which branch?', header: 'Branch' }],
  };

  it.each<[string, World, string, Record<string, unknown>?]>([
    ['the room has no live bridge', { bridge: null }, ROOM_SESSION],
    ['no room owns the session', {}, LONE_SESSION],
    [
      'the chat is a group, however many approvers are in it',
      { bridge: bridgeOn({ platformChatType: 'group' }) },
      ROOM_SESSION,
    ],
    [
      'the chat’s person is not on the approver list',
      { keys: { [AGENT_AUTHOR]: '/agents/ana', [APPROVER_AUTHOR]: STRANGER_KEY } },
      ROOM_SESSION,
    ],
    [
      'the roster’s only outsider came through a different bot',
      { keys: { [AGENT_AUTHOR]: '/agents/ana', [APPROVER_AUTHOR]: OTHER_BOT_KEY } },
      ROOM_SESSION,
    ],
    ['the chat’s subject cannot be built', { subject: null }, ROOM_SESSION],
    [
      'the chat’s binding is turned off',
      { binding: { ...BOUND, bridge: 'off', roomId: null } },
      ROOM_SESSION,
    ],
    [
      'the chat’s binding moved to another room',
      { binding: { ...BOUND, roomId: 'room_other' } },
      ROOM_SESSION,
    ],
    ['the chat’s binding was deleted', { binding: null }, ROOM_SESSION],
    ['the Ask is a question, which the button path cannot carry', {}, ROOM_SESSION, questionEvent],
  ])(
    'sends nothing, and records no standing card, when %s',
    async (_label, world, session, event) => {
      startDelivery(world);
      park(session, event ?? approvalEvent());
      await expectNoPublish();
      expect(delivery.hasStandingCard(ROOM_ID, AGENT_AUTHOR)).toBe(false);
    }
  );

  it('reads the allowlist the way the setup form stores it, one id per line', async () => {
    startDelivery({ approvers: ' 145223 \n 999999 ' });
    park(ROOM_SESSION, approvalEvent());
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  });

  describe('the standing-card record', () => {
    it('says a card is standing for the agent it sent one for, and forgets it once the turn resolves', async () => {
      startDelivery();
      park(ROOM_SESSION, approvalEvent());
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

      expect(delivery.hasStandingCard(ROOM_ID, AGENT_AUTHOR)).toBe(true);
      expect(delivery.hasStandingCard(ROOM_ID, 'author-someone-else')).toBe(false);
      expect(delivery.hasStandingCard('room_other', AGENT_AUTHOR)).toBe(false);

      getOrCreateProjector(ROOM_SESSION, '/work/alpha').resolveInteraction('tc-1', 'approved');
      expect(delivery.hasStandingCard(ROOM_ID, AGENT_AUTHOR)).toBe(false);
    });

    // A refusal comes back as a RESULT, not a throw. Recording it would suppress
    // the waiting sentence for a card that was never sent — silence for the approver.
    it.each([
      [
        'the consent gate refused it',
        {
          messageId: 'm-1',
          deliveredTo: 0,
          rejected: [{ endpointHash: 'e', reason: 'initiate_denied' }],
        },
      ],
      [
        'the platform refused it',
        {
          messageId: 'm-1',
          deliveredTo: 1,
          adapterResult: { success: false, error: 'chat not found' },
        },
      ],
      ['no adapter handled it', { messageId: 'm-1', deliveredTo: 0 }],
    ])('records nothing when %s', async (_label, result) => {
      publish.mockResolvedValue(result);
      startDelivery();
      park(ROOM_SESSION, approvalEvent());
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
      expect(delivery.hasStandingCard(ROOM_ID, AGENT_AUTHOR)).toBe(false);
    });
  });
});

/**
 * Assert nothing was published, having given the delivery's async path a turn
 * of the event loop to run.
 *
 * The `await` matters: `deliver` is async, so an assertion made synchronously
 * after `park` would pass even against a version that publishes to everyone.
 */
async function expectNoPublish(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  expect(publish).not.toHaveBeenCalled();
}
