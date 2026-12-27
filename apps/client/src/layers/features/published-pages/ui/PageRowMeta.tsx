import { Fragment, type ReactNode } from 'react';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { teamMemberFace, useTeamRoster } from '@/layers/entities/team';
import { appRoutes, formatRelativeTime } from '@/layers/shared/lib';
import { useProfileDeepLink, useSafeNavigate } from '@/layers/shared/model';
import { IdentityAvatar } from '@/layers/shared/ui';

/** A link inside a row sits above the row's stretched link, so it takes its own click. */
const INNER_LINK =
  'relative z-10 rounded-sm hover:text-foreground hover:underline focus-visible:outline-2';

/** Which parts the meta line shows: the agent profile drops the publisher. */
export type MetaParts = 'publisher-room' | 'publisher' | 'room';

/**
 * The publisher, with their face and a link to their profile. An unknown
 * publisher (a page from before attribution) reads as a dashed box.
 */
function Publisher({ publisher }: { publisher: PageRow['publisher'] }) {
  const { data } = useTeamRoster();
  const { open } = useProfileDeepLink();
  if (!publisher) {
    return (
      <span className="text-faint inline-flex items-center gap-1.5 italic">
        <span
          aria-hidden
          className="border-faint size-4 shrink-0 rounded-sm border border-dashed"
        />
        Publisher unknown
      </span>
    );
  }
  const member = data?.members.find(
    (m) => m.id === publisher.agentId || m.agent?.manifestId === publisher.agentId
  );
  const face = member ? teamMemberFace(member) : null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {face && (
        <IdentityAvatar
          size="xs"
          color={face.color}
          emoji={face.emoji}
          nickname={face.nickname}
          fallback={face.fallback}
          badge={null}
          aria-hidden
        />
      )}
      {member ? (
        <button type="button" tabIndex={-1} className={INNER_LINK} onClick={() => open(member.id)}>
          {publisher.name}
        </button>
      ) : (
        <span>{publisher.name}</span>
      )}
    </span>
  );
}

/** The room a page came from, as a link, or "Direct chat". */
function Room({ room }: { room: PageRow['room'] }) {
  const navigate = useSafeNavigate();
  if (!room) return <span>Direct chat</span>;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={INNER_LINK}
      onClick={() => void navigate?.({ ...appRoutes.channels(), search: { id: room.roomId } })}
    >
      {room.name}
    </button>
  );
}

/**
 * A row's second line (spec §3): who published it, where, and when it last
 * changed (the exact time on hover).
 */
export function PageRowMeta({ page, parts }: { page: PageRow; parts: MetaParts }) {
  const changed = new Date(page.lastChangedAt);
  const items: ReactNode[] = [];
  if (parts !== 'room') items.push(<Publisher key="p" publisher={page.publisher ?? null} />);
  if (parts !== 'publisher') items.push(<Room key="r" room={page.room ?? null} />);
  if (!Number.isNaN(changed.getTime())) {
    items.push(
      <time key="t" dateTime={page.lastChangedAt} title={changed.toLocaleString()}>
        {formatRelativeTime(page.lastChangedAt)}
      </time>
    );
  }
  return (
    <p className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
      {/* Each dot stays with the part after it, so a wrapped line never ends on one. */}
      {items.map((item, index) =>
        index === 0 ? (
          <Fragment key={index}>{item}</Fragment>
        ) : (
          <span key={index} className="inline-flex items-center gap-x-1.5 whitespace-nowrap">
            <span aria-hidden>·</span>
            {item}
          </span>
        )
      )}
    </p>
  );
}
