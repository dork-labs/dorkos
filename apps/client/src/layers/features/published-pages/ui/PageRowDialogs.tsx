import { useState } from 'react';
import { toast } from 'sonner';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/layers/shared/ui';
import { updatedText } from '../lib/page-copy';
import { usePageShare, useTakeDownPage, useUpdatePage } from '../model/use-published-pages';
import { PageDetailsDialog } from './PageDetailsDialog';
import { ShareDialog } from './ShareDialog';

/**
 * Everything a row can do to its page: copy its link, update it, share it,
 * stop sharing and take it down, with the dialogs that ask first. The row and
 * its menu call these; {@link PageRowDialogs} draws what they open.
 *
 * @param page - The page.
 */
export function usePageRowActions(page: PageRow) {
  const update = useUpdatePage();
  const takeDown = useTakeDownPage();
  const unshare = usePageShare('unshare');
  const [confirming, setConfirming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [details, setDetails] = useState(false);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(page.link);
      toast.success('Link copied.');
    } catch {
      toast.error('Couldn’t copy the link.');
    }
  }

  async function runUpdate() {
    const result = await update.run(page);
    if (result) toast.success(updatedText(result));
  }

  async function runTakeDown() {
    setConfirming(false);
    if (await takeDown.run(page)) toast.success(`“${page.title}” was taken down.`);
  }

  async function runUnshare() {
    setStopping(false);
    if (await unshare.run(page)) toast.success('Only you can open it again.');
  }

  return {
    page,
    shared: Object.values(page.waysIn).some(Boolean),
    error: update.error ?? takeDown.error ?? unshare.error,
    updating: update.isPending,
    takingDown: takeDown.isPending,
    unsharing: unshare.isPending,
    copyLink,
    runUpdate,
    runTakeDown,
    runUnshare,
    confirming,
    setConfirming,
    sharing,
    setSharing,
    stopping,
    setStopping,
    details,
    setDetails,
  };
}

/** What {@link usePageRowActions} returns. */
export type PageRowActions = ReturnType<typeof usePageRowActions>;

/** The dialogs a row's actions open: details, share, stop sharing and take down. */
export function PageRowDialogs({ actions }: { actions: PageRowActions }) {
  const { page } = actions;
  return (
    <>
      <PageDetailsDialog page={page} open={actions.details} onOpenChange={actions.setDetails} />
      <ShareDialog
        page={page}
        open={actions.sharing}
        onOpenChange={actions.setSharing}
        onStopSharing={() => actions.setStopping(true)}
      />
      {/* Sharing again makes a new password, so stopping cuts people off: confirm it. */}
      <AlertDialog open={actions.stopping} onOpenChange={actions.setStopping}>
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
            <AlertDialogAction variant="destructive" onClick={() => void actions.runUnshare()}>
              Stop sharing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={actions.confirming} onOpenChange={actions.setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Take down “{page.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Its link stops working and its files are deleted. Its open history is cleared.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void actions.runTakeDown()}>
              Take down
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
