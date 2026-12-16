import { useMutation, useQueryClient } from '@tanstack/react-query';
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
 * started it reports them. Either way the installed list and the update
 * check are refreshed, so the row shows the version installed now and
 * whether a newer one is on offer again.
 */
export function useRevertUpdate() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation<RevertUpdateResult, Error, RevertUpdateArgs>({
    mutationFn: ({ name, options }) => transport.revertMarketplaceUpdate(name, options),
    meta: { suppressErrorToast: true },
    onSettled: async (_result, _err, { name }) => {
      void queryClient.invalidateQueries({ queryKey: marketplaceKeys.updates() });
      void queryClient.invalidateQueries({ queryKey: marketplaceKeys.packageDetail(name) });
      // A reinstall can change the package's slash commands (UX-12).
      void queryClient.invalidateQueries({ queryKey: ['commands'] });
      // Awaited: the row leaves "Undoing…" only once the list shows the version now installed.
      await queryClient.invalidateQueries({ queryKey: marketplaceKeys.installed() });
    },
  });
}
