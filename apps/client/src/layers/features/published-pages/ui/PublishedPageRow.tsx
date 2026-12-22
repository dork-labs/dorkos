import { useState, type ReactNode } from 'react';
import { ExternalLink, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { formatRelativeTime } from '@/layers/shared/lib';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ExternalLinkAnchor,
} from '@/layers/shared/ui';
import { pinnedText, updatedText, versionText, whoCanOpen } from '../lib/page-copy';
import { usePageShare, useTakeDownPage, useUpdatePage } from '../model/use-published-pages';
import { PageDetailsDialog } from './PageDetailsDialog';
import { ShareDialog } from './ShareDialog';

/** Phone rows are cards: each action keeps its label's width, at a 44px target. */
const ACTION = 'max-sm:min-h-11';

/**
 * A page's address with a break chance after each slash and dot, so a long one
 * wraps at its parts and is never cut short.
 *
 * @param link - The address, as shown.
 */
function withBreaks(link: string): ReactNode[] {
  return link
    .split(/(?<=[./])/)
    .flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]));
}

/**
 * One published page (spec `publish-and-share` §12.2): its title, address, who
 * can open it, the version shown and when it last changed, with Open, Share,
 * Update and Take down. Details shows its list, versions and who opened it. A
 * shared page also has Stop sharing in its menu, the owner's undo, behind one
 * confirm. On a phone the actions sit under the text.
 */
export function PublishedPageRow({ page }: { page: PageRow }) {
  const update = useUpdatePage();
  const takeDown = useTakeDownPage();
  const unshare = usePageShare('unshare');
  const [confirming, setConfirming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [details, setDetails] = useState(false);
  const changed = new Date(page.lastChangedAt);
  const changedOk = !Number.isNaN(changed.getTime());

  async function handleUpdate() {
    const result = await update.run(page);
    if (result) toast.success(updatedText(result));
  }

  async function handleTakeDown() {
    setConfirming(false);
    if (await takeDown.run(page)) toast.success(`“${page.title}” was taken down.`);
  }

  async function handleUnshare() {
    setStopping(false);
    if (await unshare.run(page)) toast.success('Only you can open it again.');
  }

  const error = update.error ?? takeDown.error ?? unshare.error;
  const shared = Object.values(page.waysIn).some(Boolean);
  return (
    <li className="flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{page.title}</p>
        <p className="text-muted-foreground font-mono text-xs [overflow-wrap:break-word]">
          {withBreaks(page.link)}
        </p>
        <p className="text-muted-foreground text-xs">
          {whoCanOpen(page.waysIn)}
          {/* A pinned page names its version in its own line below, so not twice. */}
          {page.pinnedVersion === null && ` · ${versionText(page)}`}
          {changedOk && (
            <>
              {' · '}
              <time dateTime={page.lastChangedAt} title={changed.toLocaleString()}>
                Updated{' '}
                {formatRelativeTime(page.lastChangedAt).replace(/^(Just now|Yesterday)/, (word) =>
                  word.toLowerCase()
                )}
              </time>
            </>
          )}
        </p>
        {page.pinnedVersion !== null && (
          <p className="text-muted-foreground text-xs">{pinnedText(page.shownVersion)}</p>
        )}
        {/* Amber, not red: none of these refusals is the person's doing. */}
        {error && (
          <p className="text-status-warning-fg text-xs" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 sm:shrink-0">
        <Button asChild variant="ghost" size="sm" className={ACTION}>
          <ExternalLinkAnchor href={page.link} aria-label={`Open ${page.title}`}>
            <ExternalLink className="size-(--size-icon-xs)" />
            Open
          </ExternalLinkAnchor>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className={ACTION}
          onClick={() => setSharing(true)}
          aria-label={`Share ${page.title}`}
        >
          Share
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className={ACTION}
          disabled={update.isPending || takeDown.isPending}
          onClick={() => void handleUpdate()}
          aria-label={`Update ${page.title}`}
        >
          {update.isPending ? 'Updating…' : 'Update'}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="max-sm:min-h-11 max-sm:min-w-11"
              disabled={takeDown.isPending}
              aria-label={`More for ${page.title}`}
            >
              <MoreHorizontal className="size-(--size-icon-sm)" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDetails(true)}>Details</DropdownMenuItem>
            {shared && (
              <DropdownMenuItem disabled={unshare.isPending} onSelect={() => setStopping(true)}>
                {unshare.isPending ? 'Stopping…' : 'Stop sharing'}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
              {takeDown.isPending ? 'Taking down…' : 'Take down'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <PageDetailsDialog page={page} open={details} onOpenChange={setDetails} />
      <ShareDialog
        page={page}
        open={sharing}
        onOpenChange={setSharing}
        onStopSharing={() => setStopping(true)}
      />
      {/* Sharing again makes a new password, so stopping cuts people off: confirm it. */}
      <AlertDialog open={stopping} onOpenChange={setStopping}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing “{page.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {page.waysIn.password
                ? 'People with the password won’t get in. Sharing again makes a new password.'
                : 'Only you will be able to open it.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleUnshare()}>
              Stop sharing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Take down “{page.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Its link stops working and its files are deleted. Its open history is cleared.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleTakeDown()}>
              Take down
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
