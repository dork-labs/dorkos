/**
 * "Undo update" with its toast (DOR-4852).
 *
 * Wraps `useRevertUpdate` for one installed row: a loading toast while the
 * earlier version goes back in, then the version installed now, or the
 * server's own sentence for why it didn't. Each undo settles its own toast
 * through its `mutateAsync` promise, so a second undo, or leaving the view
 * while "Confirm it's you" is up, never leaves a toast spinning.
 *
 * @module features/marketplace/model/use-revert-update-with-toast
 */
import { useCallback } from 'react';
import { toast } from 'sonner';

import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { humanizePackageName } from '@/layers/shared/lib';
import { useRevertUpdate, useRevertingInstallPaths } from '@/layers/entities/marketplace';
import { installationPlace } from '../lib/installed-updates';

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
      const toastId = toast.loading(`Undoing the update of ${subject}…`);
      const { version, contentHash } = pkg.undo;
      mutateAsync({
        name: pkg.name,
        options: { installPath: pkg.installPath, version, contentHash },
      })
        .then((result) => {
          toast.success(`${subject} is back on ${result.version}.`, { id: toastId });
        })
        .catch((err: Error) => {
          toast.error(`Couldn’t undo the update of ${subject}.`, {
            id: toastId,
            description: err.message,
          });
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
