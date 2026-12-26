import type { ReactNode } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import { AgentAvatar } from '@/layers/entities/agent';
import { DIRECT_CHAT_TITLE, useDirectChat } from '@/layers/entities/room';
import {
  getOriginDescriptor,
  SessionOriginMark,
  sessionDisplayTitle,
} from '@/layers/entities/session';
import { AccountBadge } from '@/layers/features/status';
import { cn, useBlockBuddies } from '@/layers/shared/lib';
import { useOneBarState } from '../model/one-bar-context';
import { useLastKnownAgent } from '../model/use-last-known-agent';
import { ChatWorkChip } from './ChatWorkChip';
import { OneBar } from './OneBar';
import { WorkLeftPill } from './WorkLeftPill';

/**
 * `/session` route bar — who you are talking to, and which conversation.
 *
 * This used to be a breadcrumb ("Team › DorkBot › Session"), which spent the
 * widest zone of the bar on two words that are true of every session and never
 * said which of your forty conversations you were reading. The identity is the
 * agent's face and name, then the session's own title (D1).
 *
 * **Nothing is fetched here** but whether this is an agent's Direct chat, a
 * cached read the chat panel already holds, and the chat's pull requests
 * (`ChatWorkChip`). The agent, its visual, the title and the origin
 * are all resolved once by the shell and ride `useOneBarState` — the title is
 * the same runtime-owned string the sidebar rows render, out of the same cache
 * and through the same {@link sessionDisplayTitle} helper, so the bar cannot
 * disagree with the list you picked the session from. It also means the title
 * arriving after the first turn updates the bar in place: the global session
 * stream patches that cache, and this re-renders.
 *
 * **Truncation (I2), and the thing to get right here.** Three items compete for
 * one 36px row and all three are user-controlled: an agent's display name, a
 * session's title, and an origin label that arrives from a bridged Telegram or
 * Slack room. They yield in a fixed order — origin label first (it collapses to
 * its icon, which keeps its meaning in a tooltip), then the title, then the
 * name — and every one of them keeps a floor, because the failure this ordering
 * exists to prevent is not an ugly bar. It is `shrink-0` on all three at once,
 * which does not truncate anything: it overflows the row and paints the
 * identity straight through the chip.
 */
export function SessionHeader({
  behindDm,
}: {
  /**
   * Said in place of the title when this is the working session behind an
   * agent's DM (DOR-3074): what it is, and the way back to the DM.
   */
  behindDm?: ReactNode;
} = {}) {
  const {
    sessionId,
    agentName,
    agentVisual,
    sessionTitle,
    sessionDirectoryName,
    origin,
    originLabel,
  } = useOneBarState();
  // An agent deleted mid-session must not blink the bar over to a folder icon
  // and a directory name (spec §5.3). The conversation on screen is still the
  // one that agent was having, and its name is still the truest thing the bar
  // can say about it.
  const { name: heldName, visual: heldVisual } = useLastKnownAgent(
    sessionId,
    agentName,
    agentVisual
  );
  const buddies = useBlockBuddies();
  // An agent's Direct chat is always called "Direct", never renamed, and its
  // DM is not an origin worth naming: it is this chat (rule S12).
  const { data: directChat } = useDirectChat(sessionId ?? null);
  const descriptor = directChat ? undefined : getOriginDescriptor(origin);
  const originText = originLabel ?? descriptor?.label;
  // A room's own `originLabel` already carries its `#` — `room-store.ts`'s
  // `resolveRoomOrigins` follows the same rule `roomDisplayTitle` does — and
  // the room origin's own glyph (`ORIGIN_GLYPH.room`) IS a literal `#`. Two
  // marks printed side by side read "# #proj-trame" (DOR-2073). Only the room
  // origin collides with its own glyph this way, so only its label is split;
  // the visible text drops the leading `#` the icon already draws, and the
  // full, spoken form survives for assistive technology in the sr-only node
  // below (the same split `RoomTitle` uses for the identical defect,
  // DOR-583).
  // Strips any leading `#`, not only a `#slug` — the client only ever has the
  // label, never the room object, so it can't tell a channel's slug from a DM
  // title that happens to start with `#`. The sr-only node below keeps the
  // full form either way.
  const bareOriginText =
    origin === 'room' && originText?.startsWith('#') ? originText.slice(1) : originText;
  // A session with no registered agent — and none ever seen — is a bare
  // directory, and the honest name for it is the directory's. The favicon's
  // hash-a-face-from-cwd fallback is deliberately NOT reached for: a face
  // implies an agent.
  const name = heldName ?? sessionDirectoryName ?? 'Chat';
  const title = directChat ? DIRECT_CHAT_TITLE : sessionDisplayTitle(sessionTitle ?? '');

  return (
    <OneBar
      identity={
        <div
          className="flex min-w-0 shrink items-center gap-1.5 text-sm @max-md/bar:gap-2"
          data-testid="session-identity"
        >
          {heldVisual ? (
            // 18px is the same glyph slot the sidebar's session rows use, so the
            // face in the bar and the face in the list are the same size. No
            // badge: the Bot mark disambiguates a column of identities, and this
            // is one identity in a 36px row. On a phone the face is 28px
            // (`sm`'s own size and radius), centred on both lines beside it.
            <AgentAvatar
              color={heldVisual.color}
              emoji={heldVisual.emoji}
              nickname={heldVisual.nickname}
              buddyPhoneSize={28}
              size="xs"
              badge={null}
              className={cn(
                '@max-md/bar:size-7 @max-md/bar:rounded-lg @max-md/bar:text-sm',
                buddies.draws(heldVisual.nickname) && '@max-md/bar:rounded-[19%]'
              )}
            />
          ) : (
            <Folder
              className="text-muted-foreground size-4 shrink-0 @max-md/bar:size-(--size-icon-md)"
              data-testid="session-directory-mark"
              aria-hidden
            />
          )}
          {/* **Two lines on a phone, one on a desktop (chat spec §4, S12).**
              Below `@md/bar` the row has about 140px for the whole identity,
              and `name › title` on one line spent it on the name and left the
              title a single glyph ("qa-tasks › C"). Stacked, each line gets the
              full width and truncates on its own: the name over the title, no
              chevron, 38px inside the 44px row — iOS's own nav-bar pattern.
              The phone size is set here rather than on the title so a
              `behindDm` line inherits it too. */}
          <div className="@max-md/bar:text-2xs flex min-w-0 shrink items-center gap-1.5 @max-md/bar:flex-col @max-md/bar:items-stretch @max-md/bar:gap-0">
            {/* Shrink weights, not shrink-0: which agent you are talking to is
                the fact worth keeping, so the name yields last — but it still
                yields, and it still stops at a floor wide enough to read a few
                letters plus the ellipsis. */}
            <span
              className="min-w-0 shrink truncate font-medium @max-md/bar:text-xs @sm/bar:min-w-[3.5rem]"
              data-testid="session-agent-name"
              title={name}
            >
              {name}
            </span>
            <ChevronRight
              className="text-muted-foreground size-(--size-icon-xs) shrink-0 @max-md/bar:hidden"
              aria-hidden
            />
            {behindDm ?? (
              <span
                className="text-muted-foreground min-w-0 shrink-[9999] truncate @sm/bar:min-w-[3rem]"
                data-testid="session-title"
                title={title}
              >
                {title}
              </span>
            )}
          </div>
        </div>
      }
      chips={
        <>
          {descriptor ? (
            <span
              className="text-muted-foreground flex max-w-[12rem] min-w-0 shrink items-center gap-1 text-sm"
              data-testid="session-origin-chip"
            >
              {/* Not decorative below the threshold: once the words are gone the
                icon is the only origin signal left, so it has to carry the
                label itself — which is exactly the mode this component already
                has. Above the threshold the visible text would be announced
                twice, so it goes back to decorative. */}
              {/* `min-w-0` is load-bearing, not tidying. A flex item's automatic
                minimum size is its CONTENT, so without it this wrapper refuses
                to shrink, the `truncate` below never engages, and the label
                spills straight past the 12rem cap on its parent — measured at
                +182px, painting over the fixed cluster. The cap only caps a box
                that is allowed to get smaller. */}
              <span className="inline-flex min-w-0 items-center gap-1 @max-md/bar:hidden">
                <SessionOriginMark origin={origin} label={originText} decorative />
                {bareOriginText === originText ? (
                  <span className="min-w-0 truncate" title={originText}>
                    {originText}
                  </span>
                ) : (
                  <>
                    {/* `select-none` so the mark a screen reader hears never
                      lands in a copied selection or matches find-in-page —
                      the same reasoning `RoomTitle` documents for the
                      identical split. */}
                    <span className="sr-only select-none">{originText}</span>
                    <span className="min-w-0 truncate" aria-hidden title={originText}>
                      {bareOriginText}
                    </span>
                  </>
                )}
              </span>
              <span className="hidden @max-md/bar:inline-flex">
                <SessionOriginMark origin={origin} label={originText} />
              </span>
            </span>
          ) : null}
          {/* Which account this session spends, after the origin (spec
              `claude-account-ui` §6.3). Draws nothing unless two or more
              accounts can be told apart. */}
          <AccountBadge sessionId={sessionId ?? null} />
          {/* The pull requests this chat and its spin-offs opened or worked
              on (W5). Draws nothing while there are none. */}
          <ChatWorkChip sessionId={sessionId ?? null} />
          {/* Commands a Stop could not end, still running (DOR-3285). */}
          <WorkLeftPill sessionId={sessionId ?? null} />
        </>
      }
    />
  );
}
