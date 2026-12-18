/**
 * "Undo update" with its toast (DOR-4852).
 *
 * Wraps `useRevertUpdate` for one installed row, then says the version
 * installed now, or the server's own sentence for why it didn't. Each undo
 * settles its own toast through its `mutateAsync` promise, so a second undo,
 * or leaving the view, never leaves a toast spinning.
 *
 * When "Confirm it's you" asks first, the sheet is the waiting state: the
 * undo runs inside the confirm itself, so no loading toast shows behind it,
 * and a sheet closed without confirming says the app's one calm line, never
 * an error: nothing changed.
 *
 * @module features/marketplace/model/use-revert-update-with-toast
 */
import { useCallback } from 'react';
import { toast } from 'sonner';

import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import {
  getActionStepUpShowing,
  humanizePackageName,
  isStepUpNotConfirmed,
  STEP_UP_NOT_CONFIRMED_MESSAGE,
  subscribeActionStepUp,
} from '@/layers/shared/lib';
import { useRevertUpdate, useRevertingInstallPaths } from '@/layers/entities/marketplace';
import { installationPlace } from '../lib/installed-updates';

/** How long to wait for "Confirm it's you" before showing the loading toast. */
const LOADING_DELAY_MS = 400;

/** Gives each undo's loading toast its own id, so it can come back after a confirm. */
let undoToastSeq = 0;

/**
 * A loading toast that shows only while no "Confirm it's you" sheet is up:
 * after a short wait for the server to ask, taken down when a sheet opens,
 * and back after the sheet closes if the undo is still running.
 *
 * @param message - The loading line.
 * @returns `settle`, which stops watching and gives the toast's id, if it is showing.
 */
function loadingUnlessConfirming(message: string) {
  const toastId = `undo-update-${++undoToastSeq}`;
  let showing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      toast.loading(message, { id: toastId });
      showing = true;
    }, LOADING_DELAY_MS);
  };
  const onSheet = () => {
    if (getActionStepUpShowing() === null) {
      // The sheet closed with the undo still running: say it is running again.
      if (timer === undefined) wait();
      return;
    }
    // A sheet up, even another action's, is the waiting state: this undo's
    // own sheet queues behind it.
    clearTimeout(timer);
    timer = undefined;
    if (showing) toast.dismiss(toastId);
    showing = false;
  };
  const unsubscribe = subscribeActionStepUp(onSheet);
  if (getActionStepUpShowing() === null) wait();
  return {
    settle: () => {
      clearTimeout(timer);
      unsubscribe();
      return showing ? toastId : undefined;
    },
  };
}

/**
 * Undo a row's last approved update, and whether a row is being undone now.
 * A row with nothing kept to go back to is left alone.
 */
export function useRevertUpdateWithToast() {
  const { mutateAsync } = useRevertUpdate();
  const reverting = useRevertingInstallPaths();

  const undo = useCallback(
    (pkg: InstalledPackage) => {
      if (!pkg.undo) return;
      const where = installationPlace(pkg);
      const name = humanizePackageName(pkg.name);
      const subject = where ? `${name} on ${where}` : name;
      const loading = loadingUnlessConfirming(`Undoing the update of ${subject}…`);
      const { version, contentHash } = pkg.undo;
      mutateAsync({
        name: pkg.name,
        options: { installPath: pkg.installPath, version, contentHash },
      })
        .then((result) => {
          const id = loading.settle();
          toast.success(`${subject} is back on ${result.version}.`, { id });
        })
        .catch((err: Error) => {
          const id = loading.settle();
          if (isStepUpNotConfirmed(err)) {
            toast(STEP_UP_NOT_CONFIRMED_MESSAGE, { id });
            return;
          }
          toast.error(`Couldn’t undo the update of ${subject}.`, { id, description: err.message });
        });
    },
    [mutateAsync]
  );

  const isUndoing = useCallback(
    (pkg: InstalledPackage) => reverting.has(pkg.installPath),
    [reverting]
  );

  return { undo, isUndoing };
}
