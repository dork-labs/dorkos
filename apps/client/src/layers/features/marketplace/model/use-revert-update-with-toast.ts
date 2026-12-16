/**
 * "Undo update" with its toast (DOR-4852).
 *
 * Wraps `useRevertUpdate` for one installed row: a loading toast while the
 * earlier version goes back in, then the version installed now, or the
 * server's own sentence for why it didn't.
 *
 * @module features/marketplace/model/use-revert-update-with-toast
 */
import { useCallback } from 'react';
import { toast } from 'sonner';

import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { humanizePackageName } from '@/layers/shared/lib';
import { useRevertUpdate } from '@/layers/entities/marketplace';
import { installationPlace } from '../lib/installed-updates';

/**
 * Undo a row's last approved update, and whether a row is being undone now.
 * A row with nothing kept to go back to is left alone.
 */
export function useRevertUpdateWithToast() {
  const { mutate, isPending, variables } = useRevertUpdate();

  const undo = useCallback(
    (pkg: InstalledPackage) => {
      if (!pkg.undo) return;
      const where = installationPlace(pkg);
      const name = humanizePackageName(pkg.name);
      const subject = where ? `${name} on ${where}` : name;
      const toastId = toast.loading(`Undoing the update of ${subject}…`);
      mutate(
        {
          name: pkg.name,
          options: { installPath: pkg.installPath, contentHash: pkg.undo.contentHash },
        },
        {
          onSuccess: (result) => {
            toast.success(`${subject} is back on ${result.version}.`, { id: toastId });
          },
          onError: (err) => {
            toast.error(`Couldn’t undo the update of ${subject}: ${err.message}`, { id: toastId });
          },
        }
      );
    },
    [mutate]
  );

  const isUndoing = (pkg: InstalledPackage) =>
    isPending && variables?.options.installPath === pkg.installPath;

  return { undo, isUndoing };
}
