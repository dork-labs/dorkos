// @vitest-environment jsdom
/**
 * One agent, one face, everywhere in a room (DOR-1002).
 *
 * Four surfaces here could not reach the fleet on their own and each used to
 * decide for itself. Two are drawn by the timeline: the message gutter, from
 * `toMessageAuthor`, and a mention's hover card. Both fell back to the author
 * row's render cache — which almost no agent fills — so the same agent wore its
 * real face in the sidebar and a bare letter in the room.
 *
 * **The other two moved rather than went** (phase R1, then R2, spec
 * `one-bar-header` §3.4 and §3.6). The masthead's roster stack and the room's
 * own mark left with the masthead, and for one phase were drawn nowhere at all.
 * They are back in the room right panel, which reads the fleet itself, so both
 * are covered here again — against `RoomPanelBody`, mounted for real.
 *
 * The one place they are NOT asserted here is the BAR, which draws the room's
 * mark for a one-to-one from the same join: it is a different widget with a
 * different bench, so it carries its own real-join file
 * (`one-bar/__tests__/ChannelsBar.face.test.tsx`). One derivation
 * (`useRoomFaces`), three surfaces, two files that mock nothing below the
 * transport.
 *
 * **This file tests the WIRING, which the unit tests cannot see.** The panel's
 * own suite proves its rows draw an override they are handed, and
 * `RoomFlow.test.tsx` proves `toMessageAuthor` does; neither notices if a caller
 * stops handing one over. So nothing here passes a face in by hand: the fleet is
 * mocked at the transport, exactly the two calls the real hook makes, and every
 * assertion is what a person would see on screen.
 *
 * The manifest names its own icon and colour rather than leaving them hashed,
 * so an assertion can name the glyph it expects — and so each case doubles as
 * proof that an agent's OWN choice arrives, not a hash that happens to look
 * stable.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import { agentAuthorRef, type RoomEntry, type RoomRosterEntry } from '@dorkos/shared/room-schemas';
import { setBlockBuddiesEnabled } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { IdentityAvatar, TooltipProvider } from '@/layers/shared/ui';
import { Conversation } from '@/layers/features/conversation';
import { RoomPanelBody } from '@/layers/features/room-management';
import { ROOM_CAPABILITIES } from '@/layers/widgets/room-view';
import { RoomFlow } from '../ui/RoomFlow';

// A mention pill reads route state to build its profile link
// (`useProfileDeepLink`), and this file mounts it with no router — without the
// stub the message body renders as "This content couldn't be displayed" and
// every face assertion below is reading an error boundary. The link's own
// behaviour has a dedicated file (`RoomMessage.click-to-profile.test.tsx`),
// which mounts a real router; here it is stubbed so the pill renders at all.
vi.mock('@/layers/shared/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/layers/shared/model')>();
  return {
    ...actual,
    useProfileDeepLink: () => ({ isOpen: false, memberId: null, open: vi.fn(), close: vi.fn() }),
  };
});

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

const KAI_PATH = '/w/kai';
const KAI_MANIFEST_ID = '01JKAIMANIFESTULID';
/** The icon Kai's own manifest carries — the face the sidebar draws for it. */
const KAI_ICON = '🦊';
const KAI_COLOR = '#15803d';

/** An agent on the roster that this cockpit's fleet has never heard of. */
const GHOST_PATH = '/w/ghost';

/**
 * One roster row, carrying what a room actually holds: an author id from a
 * different id space than the manifest, no cached face, and the `agentRef`
 * that is the only bridge between the two.
 */
function agentMember(id: string, displayName: string, path: string): RoomRosterEntry {
  return {
    roomId: 'room-1',
    authorId: id,
    responseMode: 'always',
    joinedAt: '2026-08-10T09:00:00.000Z',
    joinedSeq: 0,
    lastReadSeq: 0,
    origin: 'local',
    author: {
      id,
      kind: 'agent',
      displayName,
      handle: displayName.toLowerCase(),
      agentRef: agentAuthorRef(path),
    },
  };
}

const KAI_MEMBER = agentMember('author-kai', 'Kai', KAI_PATH);
const GHOST_MEMBER = agentMember('author-ghost', 'Ghost', GHOST_PATH);

/**
 * The room the panel reads, holding these members.
 *
 * The panel is addressed by id and reads everything else — including the room's
 * KIND — from the server's copy, so a direct message has to be answered as one
 * here rather than asserted about a channel.
 */
function roomHolding(members: RoomRosterEntry[], kind: 'channel' | 'dm' = 'channel') {
  return {
    id: 'room-1',
    kind,
    slug: kind === 'dm' ? null : 'general',
    title: kind === 'dm' ? 'Kai' : 'General',
    topic: null,
    archived: false,
    ambientMaxEntries: 30,
    createdAt: '2026-08-10T09:00:00.000Z',
    lastActivityAt: '2026-08-10T10:00:00.000Z',
    unreadCount: 0,
    participants: null,
    members,
    viewerAuthorId: 'author-you',
    reactionFrequents: [],
  };
}

/** A post by Kai that also mentions Kai, spanned exactly as the server spans it. */
const MENTION_TEXT = 'ask @kai about it';
const ENTRY: RoomEntry = {
  roomId: 'room-1',
  seq: 1,
  id: 'entry-1',
  authorId: 'author-kai',
  kind: 'post',
  body: { text: MENTION_TEXT },
  mentions: ['author-kai'],
  mentionSpans: [
    { offset: MENTION_TEXT.indexOf('@kai'), length: '@kai'.length, authorId: 'author-kai' },
  ],
  sessionId: null,
  cascadeRoot: 'entry-1',
  cascadeDepth: 0,
  parentEntryId: null,
  threadRootEntryId: null,
  signature: null,
  createdAt: '2026-08-10T10:00:00.000Z',
};

/** The fleet answering for Kai — and never for Ghost — through the real two calls. */
function fleetAnswering(): Partial<Transport> {
  return {
    listMeshAgentPaths: vi.fn().mockResolvedValue({ agents: [{ projectPath: KAI_PATH }] }),
    resolveAgents: vi.fn().mockResolvedValue({
      [KAI_PATH]: {
        id: KAI_MANIFEST_ID,
        runtime: 'claude-code',
        icon: KAI_ICON,
        color: KAI_COLOR,
      },
    }),
  } as unknown as Partial<Transport>;
}

function renderIn(ui: ReactNode, overrides: Partial<Transport>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const transport = createMockTransport(overrides);
  transport.listRooms = vi.fn().mockResolvedValue([]);
  render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>
          <TooltipProvider>
            {/* The same conversation the room mounts (`RoomSurface`): its rows read
              capabilities from it, so a bench without one is testing a component
              in a state the app never puts it in. */}
            <Conversation.Root surface="room" capabilities={ROOM_CAPABILITIES} anchor="rail">
              {children}
            </Conversation.Root>
          </TooltipProvider>
        </TransportProvider>
      </QueryClientProvider>
    ),
  });
  return { transport };
}

/**
 * What each disc of a kind drew, in document order.
 *
 * The FIRST child of each, because a disc may also carry an `sr-only` name and
 * reading the whole subtree would compare a glyph against a glyph plus a name. A
 * list rather than one, so a render holding a resolvable and an unresolvable
 * agent can be read in a single tick.
 */
function glyphsOf(slot: string): string[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-slot="${slot}"]`)].map(
    (disc) => disc.firstElementChild?.textContent ?? ''
  );
}

/** The timeline, rendered for one room's roster. */
function timeline(members: RoomRosterEntry[]) {
  return (
    <RoomFlow
      roomId="room-1"
      roomName="general"
      viewerAuthorId="author-you"
      entries={[ENTRY]}
      members={members}
      lastReadSeq={null}
      reactionFrequents={[]}
      isLoading={false}
      error={null}
      onAddAgents={vi.fn()}
      onOpenThread={vi.fn()}
    />
  );
}

describe('an agent wears its own face across a room', () => {
  it('draws the same manifest face in the message gutter', async () => {
    renderIn(timeline([KAI_MEMBER]), fleetAnswering());

    expect(await screen.findByText(/ask/)).toBeInTheDocument();
    await waitFor(() => expect(glyphsOf('message-author-avatar')).toEqual([KAI_ICON]));
  });

  it('draws the stored nickname’s buddy in the gutter once Block Buddies is on', async () => {
    // The roster's nickname, for an agent the fleet read has no face for: the
    // gutter has to join it from the roster, because no message carries one.
    const nickname = 'Example 1';
    const ghost = { ...GHOST_MEMBER, author: { ...GHOST_MEMBER.author, nickname } };
    renderIn(
      <>
        <RoomFlow
          roomId="room-1"
          roomName="general"
          viewerAuthorId="author-you"
          entries={[{ ...ENTRY, authorId: 'author-ghost' }]}
          members={[KAI_MEMBER, ghost]}
          lastReadSeq={null}
          reactionFrequents={[]}
          isLoading={false}
          error={null}
          onAddAgents={vi.fn()}
          onOpenThread={vi.fn()}
        />
        <IdentityAvatar data-slot="expected" kind="agent" color="#888888" nickname={nickname} />
      </>,
      fleetAnswering()
    );
    await screen.findByText(/ask/);
    expect(glyphsOf('message-author-avatar')).toEqual(['G']);

    act(() => setBlockBuddiesEnabled(true));
    const drawing = (slot: string) =>
      document.querySelector(`[data-slot="${slot}"] [data-slot="avatar-view"]`)?.innerHTML;
    await waitFor(() => expect(drawing('message-author-avatar')).toContain('<svg'));
    expect(drawing('message-author-avatar')).toBe(drawing('expected'));
  });

  it('draws the same manifest face on the hover card a mention opens', async () => {
    // The card opens off a message whose disc is already wearing the face, so a
    // card reading the author row's cache instead put two faces for one agent
    // on screen at once — the sharpest form of the bug this ticket closes.
    const user = userEvent.setup();
    renderIn(timeline([KAI_MEMBER]), fleetAnswering());

    // Hovered before the fleet has necessarily answered, then waited on: a
    // fleet answer that lands after the pill was drawn reaches it only through
    // the context, which is the path that used to be missing entirely.
    //
    // Queried inside the message BODY: the row's own header names Kai too, and
    // `findByText` would not know which one it had.
    const pill = await waitFor(() => {
      const body = document.querySelector('[data-slot="message-content"]');
      const found = body?.querySelector<HTMLElement>('[data-kind]');
      if (!found) throw new Error('no resolved mention pill yet');
      return found;
    });
    await user.hover(pill);
    await screen.findByText('View profile');

    const card = document.querySelector('[data-slot="identity-hover-card"]');
    expect(card).not.toBeNull();
    await waitFor(() =>
      expect(
        card?.querySelector('[data-slot="identity-avatar"]')?.firstElementChild?.textContent
      ).toBe(KAI_ICON)
    );
  });

  it('keeps the honest letter in the gutter too, beside a face it could resolve', async () => {
    const ghostEntry: RoomEntry = { ...ENTRY, id: 'entry-2', authorId: 'author-ghost' };
    renderIn(
      <RoomFlow
        roomId="room-1"
        roomName="general"
        viewerAuthorId="author-you"
        entries={[ENTRY, ghostEntry]}
        members={[KAI_MEMBER, GHOST_MEMBER]}
        lastReadSeq={null}
        reactionFrequents={[]}
        isLoading={false}
        error={null}
        onAddAgents={vi.fn()}
        onOpenThread={vi.fn()}
      />,
      fleetAnswering()
    );

    await waitFor(() => expect(glyphsOf('message-author-avatar')[0]).toBe(KAI_ICON));
    expect(glyphsOf('message-author-avatar')[1]).toBe('G');
  });

  it('draws the same manifest face on the roster row in the room panel', async () => {
    // The roster that went with the masthead, rebuilt in the right panel (phase
    // R2). The panel reads the fleet itself, which is what lets it draw a real
    // face again — and what makes it able to draw a WRONG one, which is the
    // thing this asserts against. Nothing is handed in by hand: the fleet is
    // mocked at the transport, and the panel is addressed only by room id.
    renderIn(<RoomPanelBody roomId="room-1" />, {
      ...fleetAnswering(),
      getRoom: vi.fn().mockResolvedValue(roomHolding([KAI_MEMBER])),
    });

    await screen.findByText('Kai');
    await waitFor(() => expect(glyphsOf('identity-avatar')).toEqual([KAI_ICON]));
  });

  it('keeps the honest letter on a roster row the fleet cannot place', async () => {
    // The other half of the same rule: a face this cockpit cannot resolve stays
    // a letter rather than becoming a hash that looks like somebody's choice.
    renderIn(<RoomPanelBody roomId="room-1" />, {
      ...fleetAnswering(),
      getRoom: vi.fn().mockResolvedValue(roomHolding([KAI_MEMBER, GHOST_MEMBER])),
    });

    await screen.findByText('Ghost');
    await waitFor(() => expect(glyphsOf('identity-avatar')[0]).toBe(KAI_ICON));
    expect(glyphsOf('identity-avatar')[1]).toBe('G');
  });

  it('gives a direct message the face of the agent it is with', async () => {
    // The room's own mark, which also went with the masthead. A DM is about who
    // is in it, so its mark is that agent's face — the same join the row below
    // it makes, rather than a letter disc for the agent the reader is looking
    // at.
    renderIn(<RoomPanelBody roomId="room-1" />, {
      ...fleetAnswering(),
      getRoom: vi.fn().mockResolvedValue(roomHolding([KAI_MEMBER], 'dm')),
    });

    // "Kai" is on screen twice in a one-to-one — it names the room AND the one
    // agent in it — so the wait is on the roster row's own control, which is
    // what has to have landed before the mark can be read.
    await screen.findByRole('button', { name: 'How loud Kai is here' });
    await waitFor(() => {
      const mark = document.querySelector(
        '[data-slot="room-avatar"], [data-slot="identity-avatar"]'
      );
      expect(mark?.textContent).toContain(KAI_ICON);
    });
  });
});
