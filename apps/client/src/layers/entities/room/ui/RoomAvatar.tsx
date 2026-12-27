/**
 * The visual mark for a room.
 *
 * @module entities/room/ui/RoomAvatar
 */
import { cva } from 'class-variance-authority';
import { Hash } from 'lucide-react';
import type { AuthorRef, Room } from '@dorkos/shared/room-schemas';
import { cn, initialOf, useBlockBuddies, type AgentVisual } from '@/layers/shared/lib';
import { IdentityAvatar } from '@/layers/shared/ui';
import { authorColor, dmCounterpart } from '../lib/room-display';

/**
 * How large a room's mark is drawn. A closed union rather than
 * `VariantProps`, which admits `null` — and `null` is exactly the value that
 * would send each variant table back to its own default again.
 */
type RoomAvatarSize = 'xs' | 'sm' | 'md';

/**
 * The size every room mark falls back to. Declared once and applied in the
 * component's own signature rather than in either variant table's
 * `defaultVariants`, because a room's mark is drawn by two different things —
 * a lucide glyph for a channel, the shared identity disc for a DM — and those
 * two carry their own, different defaults. Left to them, an unspecified size
 * silently gave a channel a 14px glyph and a DM a 28px disc in the same
 * sidebar row.
 */
const DEFAULT_SIZE: RoomAvatarSize = 'xs';

/** The channel glyph scales with `size` too, so it reads at the same
 * visual weight as the disc it stands in for at that size. */
const roomAvatarIconVariants = cva('text-muted-foreground shrink-0', {
  variants: {
    size: {
      xs: 'size-3.5',
      sm: 'size-5',
      md: 'size-6',
    },
  },
});

/**
 * How many faces a group conversation's mark draws, and how far they overlap,
 * per size.
 *
 * **`xs` is the sidebar, and the sidebar's slot is 18px wide.** Three faces at
 * `-space-x-1.5` measure 48px there: they used to run 7px UNDER the room's own
 * title, and two measured 34px, which spilled past the gutter every other row's
 * glyph starts on. Two faces at −14px measure 18 + 18 − 14 = 22px — the room
 * between the slot and the label column, exactly (design-decisions §1).
 *
 * `sm` and `md` are drawn in roomier places (the masthead, the picker), so they
 * keep three and the roster's own overlap, which is what makes a group's mark
 * and the room header's roster read as one idea.
 */
const FACE_STACK = {
  xs: { maxFaces: 2, overlap: '-space-x-3.5' },
  sm: { maxFaces: 3, overlap: '-space-x-1.5' },
  md: { maxFaces: 3, overlap: '-space-x-1.5' },
} as const satisfies Record<RoomAvatarSize, { maxFaces: number; overlap: string }>;

export interface RoomAvatarProps {
  /** The room to draw a mark for. */
  room: Pick<Room, 'id' | 'kind' | 'title'>;
  /**
   * Who is in the room, when the caller knows — `RoomSummary.participants` from
   * the list, or the resolved roster of a room already open. Only a direct
   * message reads it, and only to fall back on when {@link RoomAvatarProps.visuals}
   * is absent.
   */
  participants?: readonly AuthorRef[] | null;
  /**
   * The faces of the agents in a direct message, already resolved against the
   * fleet by the caller.
   *
   * **This is what makes the mark a face rather than a letter (DOR-582).** An
   * agent's emoji and colour are a client-side hash of its manifest id whenever
   * it has no stored override, which is the case for most of a real fleet — so
   * `AuthorRef.emoji`, a server-side render cache, is empty for nearly everyone
   * and the fallback below drew a letter for them. Only the caller can resolve
   * the real face, because only it can match a participant back to the fleet.
   *
   * One face draws one disc, several draw a stack. Absent or empty falls back to
   * the letter disc.
   */
  visuals?: readonly AgentVisual[] | null;
  /** How large to draw the mark. Defaults to `xs`, the sidebar's size. */
  size?: RoomAvatarSize;
  /**
   * How many faces a group conversation's stack draws before it stops.
   * Defaults to {@link FACE_STACK}'s entry for {@link RoomAvatarProps.size}.
   */
  maxFaces?: number;
  /**
   * How far the faces in that stack overlap, as a Tailwind `-space-x-*` class.
   * Defaults to {@link FACE_STACK}'s entry for {@link RoomAvatarProps.size}.
   */
  overlap?: string;
  /**
   * Classes for each face in a group conversation's stack, not the stack.
   *
   * For a caller whose slot is narrower than two full faces: the sidebar shrinks
   * them so the stack holds its 18px slot (Phase 4 P3). Absent, every face is
   * drawn at {@link RoomAvatarProps.size}, as everywhere else.
   */
  faceClassName?: string;
  /** A single face's Block Buddy side on a phone, for a slot that grows there (DOR-3065). */
  buddyPhoneSize?: number;
  /**
   * Whether an agent in this direct message is working right now. Draws a soft
   * live dot on the face's top-right corner; ignored for a channel, whose `#`
   * is a place rather than somebody who could be busy.
   *
   * **Soft, on purpose.** The dot breathes rather than throwing out a ring:
   * a sidebar can hold several busy faces at once, and a column of ripples is
   * louder than the fact it reports. Under reduced motion it holds still and
   * stays, because the fact outlives the preference.
   */
  working?: boolean;
  className?: string;
}

/**
 * The live dot a working direct message wears on its face.
 *
 * Decoration only: the mark it sits on is hidden from assistive technology, so
 * the row that draws the mark says "working" in words of its own.
 *
 * On a buddy it is smaller and sits outside the corner. A buddy's eyes reach
 * near its edge, and the emoji's dot covered one on most of them.
 */
function WorkingFaceDot({ onBuddy }: { onBuddy: boolean }) {
  return (
    <span
      aria-hidden
      data-slot="room-avatar-working"
      className={cn(
        'ring-sidebar absolute -top-px -right-px size-2 rounded-full ring-2',
        'bg-status-success motion-safe:animate-pulse',
        onBuddy && '-top-[3px] -right-[3px] size-1.5 ring-1 max-md:-top-1 max-md:-right-1'
      )}
    />
  );
}

/** What both of the experiment's group marks draw from. */
interface BuddyGroupProps {
  /** The agents' faces, in roster order. */
  faces: readonly AgentVisual[];
  /** Whether to draw the group's one live dot. */
  working: boolean;
  className?: string;
}

/**
 * A group's small mark while Block Buddies is on (DOR-3065): one whole face, with
 * a second tile peeking out behind it. Never two half-faces.
 *
 * Both tiles are the slot less 2px, so one rule covers the 18px slot and the
 * 24px one a phone's sidebar has. They keep the mini drawing at either size.
 * Any number of agents looks the same, because the title beside it names them.
 */
function BuddyGroupMark({ faces, working, className }: BuddyGroupProps) {
  const [front, back] = faces as [AgentVisual, AgentVisual];
  return (
    <span
      aria-hidden
      data-slot="room-avatar"
      className={cn('relative size-[18px] shrink-0', className)}
    >
      <IdentityAvatar
        kind="agent"
        size="xs"
        badge={null}
        color={back.color}
        // No emoji: too little of this tile shows to read one, so an agent with
        // no buddy shows its colour here.
        nickname={back.nickname}
        className="absolute -top-px -left-px size-[calc(100%-2px)]"
      />
      <IdentityAvatar
        kind="agent"
        size="xs"
        badge={null}
        color={front.color}
        emoji={front.emoji}
        nickname={front.nickname}
        className="text-2xs absolute right-0 bottom-0 size-[calc(100%-2px)] max-md:text-xs"
      />
      {working && <WorkingFaceDot onBuddy />}
    </span>
  );
}

/** The most agents a large group mark draws in full. More than this and it counts. */
const LARGE_GROUP_LIMIT = 3;

/**
 * A group's large mark while Block Buddies is on (DOR-3065): faces side by side,
 * never overlapped, because a full buddy's eyes reach near its edge.
 *
 * Past {@link LARGE_GROUP_LIMIT} it draws two faces and says how many it left out.
 * An agent whose face could not be found is counted too, never dropped.
 */
function BuddyGroupRow({
  faces,
  agentCount,
  size,
  working,
  className,
}: BuddyGroupProps & { agentCount: number; size: Exclude<RoomAvatarSize, 'xs'> }) {
  const shown = agentCount > LARGE_GROUP_LIMIT ? faces.slice(0, 2) : faces;
  const left = agentCount - shown.length;
  return (
    <span
      aria-hidden
      data-slot="room-avatar"
      className={cn('relative flex shrink-0 items-center gap-1', className)}
    >
      {shown.map((face, i) => (
        <IdentityAvatar
          key={i}
          kind="agent"
          size={size}
          color={face.color}
          emoji={face.emoji}
          nickname={face.nickname}
        />
      ))}
      {left > 0 && (
        <span
          data-slot="room-avatar-more"
          className={cn(
            'bg-foreground/10 text-foreground flex shrink-0 items-center justify-center rounded-[19%] text-xs font-medium',
            size === 'md' ? 'size-9' : 'size-7'
          )}
        >
          +{left}
        </span>
      )}
      {working && <WorkingFaceDot onBuddy />}
    </span>
  );
}

/**
 * A room's mark: `#` for a channel, and for a direct message the agent it is
 * with — the same emoji and colour that agent carries everywhere else in the
 * cockpit. A conversation with several agents in it draws them as a stack, so a
 * group reads as a group before you read its name. While Block Buddies is on, a
 * group takes one of the two marks above instead, and `maxFaces`, `overlap` and
 * `faceClassName` are not read.
 *
 * **A DM's face is an agent's face, and is drawn as one** — the filled square
 * with the bot mark, not the round person disc. The mark said "agent" in its
 * colour and emoji and "person" in its shape, in the sidebar, the masthead and
 * the command palette at once, because all three draw this one component.
 *
 * A DM whose faces the caller has not resolved falls back to a letter disc
 * tinted from the room's own id. That is stable and honest: guessing an agent
 * from the room's title would silently swap a person's avatar the moment two
 * agents shared a display name.
 *
 * Decorative — every use sits beside the room's name in text, so the mark is
 * hidden from assistive technology.
 */
export function RoomAvatar({
  room,
  participants,
  visuals,
  size = DEFAULT_SIZE,
  maxFaces = FACE_STACK[size].maxFaces,
  overlap = FACE_STACK[size].overlap,
  faceClassName,
  buddyPhoneSize,
  working = false,
  className,
}: RoomAvatarProps) {
  const buddies = useBlockBuddies();

  // Everything that is not a direct message is a place, and a place is drawn
  // `#`. Written as "not a DM" rather than "is a channel" because the fallback
  // matters more than the match: a DM's mark is a person's face, and the one
  // outcome worth ruling out is a room being handed somebody's face because its
  // kind was not the one this branch expected.
  if (room.kind !== 'dm') {
    return (
      <Hash
        aria-hidden
        data-slot="room-avatar"
        className={cn(roomAvatarIconVariants({ size }), className)}
      />
    );
  }

  const faces = (visuals ?? []).slice(0, maxFaces);

  if (faces.length === 1) {
    return (
      <IdentityAvatar
        aria-hidden
        // A direct message's counterpart is an agent by construction — that is
        // what `dmCounterpart` looks for and all a DM can be with. Saying so
        // here is what makes the sidebar row, the room masthead and the command
        // palette draw the agent shape, since all three draw this mark.
        kind="agent"
        size={size}
        color={faces[0]!.color}
        emoji={faces[0]!.emoji}
        nickname={faces[0]!.nickname}
        buddyPhoneSize={buddyPhoneSize}
        className={className}
      >
        {working && <WorkingFaceDot onBuddy={buddies.draws(faces[0]!.nickname)} />}
      </IdentityAvatar>
    );
  }

  if (faces.length > 1 && visuals && buddies.on) {
    if (size === 'xs') {
      return <BuddyGroupMark faces={visuals} working={working} className={className} />;
    }
    const agents = participants?.filter((author) => author.kind === 'agent').length ?? 0;
    return (
      <BuddyGroupRow
        faces={visuals}
        agentCount={Math.max(visuals.length, agents)}
        size={size}
        working={working}
        className={className}
      />
    );
  }

  if (faces.length > 1) {
    return (
      <span
        aria-hidden
        data-slot="room-avatar"
        className={cn('relative flex shrink-0 items-center', overlap, className)}
      >
        {faces.map((face, i) => (
          <IdentityAvatar
            // Faces come in roster order and a roster is deterministic
            // (`RoomStore.listMembers`), so position is a stable identity here —
            // and two agents can legitimately hash to the same emoji, which
            // rules the face itself out as a key.
            key={i}
            kind="agent"
            size={size}
            color={face.color}
            emoji={face.emoji}
            nickname={face.nickname}
            className={faceClassName}
          />
        ))}
        {working && <WorkingFaceDot onBuddy={false} />}
      </span>
    );
  }

  const counterpart = dmCounterpart(participants);
  return (
    <IdentityAvatar
      aria-hidden
      // Only when there IS a counterpart: it is an agent, and the same DM must
      // not change shape depending on whether its face happened to resolve.
      // With no counterpart this is the room's own letter and nobody's face, so
      // it claims nothing.
      kind={counterpart === null ? undefined : 'agent'}
      size={size}
      color={counterpart?.color ?? authorColor(counterpart?.id ?? room.id)}
      emoji={counterpart?.emoji}
      // Only this branch can carry one: `visuals` above is a fleet-resolved
      // `AgentVisual`, which is emoji and colour and has no photo in it. Here
      // the counterpart is a full `AuthorRef` off the roster, so whatever the
      // render cache holds for them reaches the disc.
      imageUrl={counterpart?.imageUrl}
      fallback={initialOf(counterpart?.displayName ?? room.title)}
      // An open room's roster carries it, so its header needn't wait for the fleet.
      nickname={counterpart?.nickname}
      buddyPhoneSize={buddyPhoneSize}
      className={className}
    >
      {working && <WorkingFaceDot onBuddy={buddies.draws(counterpart?.nickname)} />}
    </IdentityAvatar>
  );
}
