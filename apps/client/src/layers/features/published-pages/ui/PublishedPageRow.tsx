import { useState, type KeyboardEvent } from 'react';
import {
  AppWindow,
  ExternalLink,
  File,
  FileText,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Users,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { cn, SPRING } from '@/layers/shared/lib';
import { Badge, Button, ExternalLinkAnchor } from '@/layers/shared/ui';
import { ACCESS_LABELS, widestAccess, type Access } from '../lib/page-filters';
import { PageRowDialogs, usePageRowActions } from './PageRowDialogs';
import { PageRowMenu } from './PageRowMenu';
import { PageRowMeta, type MetaParts } from './PageRowMeta';

/** The icon beside each access label. */
const ACCESS_ICONS: Readonly<Record<Access, typeof Lock>> = {
  'only-you': Lock,
  password: KeyRound,
  list: Users,
  link: Globe,
};

/** Taking a page down fades and folds its row; the rest close the gap with a spring. */
const ROW_MOTION = {
  layout: true,
  exit: { opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0 },
  transition: {
    default: { duration: 0.2, ease: 'easeIn' },
    layout: SPRING.snap,
  },
} as const;

/** Hover and focus reveal the row's quick actions; reduced motion shows them at once. */
const REVEAL =
  'opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none';

/** The tile for each kind of page. One the app has no record of gets a plain page, neither doc nor site. */
const KIND_ICONS: Readonly<Record<'doc' | 'site' | 'unknown', typeof File>> = {
  doc: FileText,
  site: AppWindow,
  unknown: File,
};

/** Props for {@link PublishedPageRow}. */
export interface PublishedPageRowProps {
  page: PageRow;
  /** `full` on the Pages screen; `compact` in a room or a profile drops access and quick actions. */
  density?: 'full' | 'compact';
  /** Which parts the second line shows. */
  meta?: MetaParts;
  /** Whether this row holds the list's one tab stop. */
  tabbable?: boolean;
  /** Called when the row's link takes focus, so the list moves its tab stop here. */
  onFocusRow?: (pageId: string) => void;
}

/**
 * Move focus to the next or previous row's link in the same list.
 *
 * @param from - The link that has focus.
 * @param step - `1` for the next row, `-1` for the one before.
 */
function focusSibling(from: HTMLElement, step: 1 | -1) {
  const list = from.closest('[data-page-list]');
  if (!list) return;
  const links = [...list.querySelectorAll<HTMLElement>('[data-page-link]')];
  links[links.indexOf(from) + step]?.focus();
}

/**
 * One published page (spec §3): a kind tile, the title, who published it,
 * where and when, who can open it, and quick actions on hover or focus. The
 * whole row opens the page. ⌘C copies its link; Shift+F10 opens its menu.
 */
export function PublishedPageRow({
  page,
  density = 'full',
  meta = 'publisher-room',
  tabbable = true,
  onFocusRow,
}: PublishedPageRowProps) {
  const actions = usePageRowActions(page);
  const [menuOpen, setMenuOpen] = useState(false);
  const full = density === 'full';
  const access = widestAccess(page);
  const AccessIcon = ACCESS_ICONS[access];
  const KindIcon = KIND_ICONS[page.kind ?? 'unknown'];

  function onKeyDown(event: KeyboardEvent<HTMLAnchorElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusSibling(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void actions.copyLink();
    } else if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault();
      setMenuOpen(true);
    }
  }

  return (
    <motion.li
      {...ROW_MOTION}
      data-page-row={page.pageId}
      className="group hover:bg-row-selected focus-within:bg-row-selected relative flex items-center gap-3 overflow-hidden rounded-lg px-3 py-2.5"
    >
      <span
        aria-hidden
        className="bg-secondary text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md max-md:size-10"
      >
        <KindIcon className="size-(--size-icon-sm) max-md:size-(--size-icon-md)" />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        {/* The badge wraps under a long title on a phone, rather than squeezing it. */}
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <ExternalLinkAnchor
            href={page.link}
            data-page-link=""
            tabIndex={tabbable ? 0 : -1}
            onKeyDown={onKeyDown}
            onFocus={() => onFocusRow?.(page.pageId)}
            className="focus-visible:after:ring-ring max-w-full min-w-0 truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 max-md:text-base"
          >
            {page.title}
          </ExternalLinkAnchor>
          {page.pinnedVersion !== null && (
            <Badge tone="warning" size="xs" className="shrink-0">
              Pinned v{page.shownVersion}
            </Badge>
          )}
        </p>
        <PageRowMeta page={page} parts={meta} />
        {full && (
          <p
            className={cn(
              'flex items-center gap-1.5 text-xs md:hidden',
              access === 'link' ? 'text-status-warning-fg' : 'text-muted-foreground'
            )}
          >
            <AccessIcon className="size-(--size-icon-xs)" aria-hidden />
            {ACCESS_LABELS[access]}
          </p>
        )}
        {/* Amber, not red: none of these refusals is the person's doing. */}
        {actions.error && (
          <p className="text-status-warning-fg text-xs" role="alert">
            {actions.error}
          </p>
        )}
      </div>
      {full && (
        <span
          className={cn(
            'flex shrink-0 items-center gap-1.5 text-xs max-md:hidden',
            access === 'link' ? 'text-status-warning-fg' : 'text-muted-foreground'
          )}
        >
          <AccessIcon className="size-(--size-icon-xs)" aria-hidden />
          {ACCESS_LABELS[access]}
        </span>
      )}
      {full && (
        <div className={cn('relative z-10 flex shrink-0 items-center gap-1 max-md:hidden', REVEAL)}>
          <Button
            variant="ghost"
            size="icon-sm"
            tabIndex={-1}
            onClick={() => void actions.copyLink()}
            aria-label={`Copy link to ${page.title}`}
          >
            <Link2 className="size-(--size-icon-sm)" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            tabIndex={-1}
            onClick={() => actions.setSharing(true)}
            aria-label={`Share ${page.title}`}
          >
            Share
          </Button>
          <Button asChild variant="ghost" size="icon-sm">
            <ExternalLinkAnchor href={page.link} tabIndex={-1} aria-label={`Open ${page.title}`}>
              <ExternalLink className="size-(--size-icon-sm)" />
            </ExternalLinkAnchor>
          </Button>
        </div>
      )}
      <PageRowMenu actions={actions} open={menuOpen} onOpenChange={setMenuOpen} />
      <PageRowDialogs actions={actions} />
    </motion.li>
  );
}
