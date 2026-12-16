import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTransport } from '@/layers/shared/model';
import type { RevertUpdateOptions, RevertUpdateResult } from '@dorkos/shared/marketplace-schemas';
import { marketplaceKeys } from '../api/query-keys';

/** Arguments passed to the undo mutation. */
export interface RevertUpdateArgs {
  /** Installed package name. */
  name: string;
  /** The installation, and the earlier version as the installed list gave it. */
  options: RevertUpdateOptions;
}

/**
 * Undo an installation's last approved update: put back the version a person
 * approved before it (`POST /api/marketplace/packages/{name}/reversal`,
 * DOR-4852). The server holds it until the owner confirms it's them.
 *
 * Failures are not toasted here (`meta.suppressErrorToast`): the caller that
 * started it reports them, through the `mutateAsync` promise. Either way the
 * installed list refreshes; once one lands, the update check is marked stale
 * without running again: refreshing it reaches every package's source.
 */
export function useRevertUpdate() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation<RevertUpdateResult, Error, RevertUpdateArgs>({
    mutationKey: marketplaceKeys.revertUpdate(),
    mutationFn: ({ name, options }) => transport.revertMarketplaceUpdate(name, options),
    meta: { suppressErrorToast: true },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: marketplaceKeys.updates(),
        refetchType: 'none',
      });
      // A reinstall can change the package's slash commands (UX-12).
      void queryClient.invalidateQueries({ queryKey: ['commands'] });
    },
    // A refused or failed undo refreshes too: what is kept, or installed, may have moved.
    onSettled: async (_result, _err, { name }) => {
      void queryClient.invalidateQueries({ queryKey: marketplaceKeys.packageDetail(name) });
      // Awaited: the row leaves "Undoing…" only once the list shows what is installed now.
      await queryClient.invalidateQueries({ queryKey: marketplaceKeys.installed() });
    },
  });
}

/** Every installation an undo is running for right now, across every caller. */
export function useRevertingInstallPaths(): ReadonlySet<string> {
  const inFlight = useMutationState({
    filters: { mutationKey: marketplaceKeys.revertUpdate(), status: 'pending' },
    select: (mutation) =>
      (mutation.state.variables as RevertUpdateArgs | undefined)?.options.installPath,
  });
  return useMemo(
    () => new Set(inFlight.filter((path): path is string => path !== undefined)),
    [inFlight]
  );
}
