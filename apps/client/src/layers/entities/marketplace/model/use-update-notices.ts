import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';
import type { UpdateNoticesView } from '@dorkos/shared/marketplace-schemas';
import { marketplaceKeys } from '../api/query-keys';

/** How long a read of the notices stays fresh; the server checks every six hours. */
export const UPDATE_NOTICES_STALE_MS = 5 * 60 * 1000;

/**
 * What the background update check found that the person hears about
 * (DOR-3069, DOR-3829): the security fixes still owed an Inbox card, the
 * ones they skipped, and the Marketplace badge's count. Read from disk on the
 * server; no marketplace is reached.
 */
export function useUpdateNotices() {
  const transport = useTransport();
  return useQuery<UpdateNoticesView>({
    queryKey: marketplaceKeys.updateNotices(),
    queryFn: () => transport.listUpdateNotices(),
    staleTime: UPDATE_NOTICES_STALE_MS,
  });
}

/** The installation and offered version a card showed. */
export interface SkipSecurityUpdateArgs {
  installPath: string;
  version: string;
}

/**
 * Skip a security fix until a newer one is on offer. The person only; the
 * server refuses a version the last check didn't offer.
 */
export function useSkipSecurityUpdate() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation<void, Error, SkipSecurityUpdateArgs>({
    mutationFn: ({ installPath, version }) => transport.skipSecurityUpdate(installPath, version),
    onSettled: () => queryClient.invalidateQueries({ queryKey: marketplaceKeys.updateNotices() }),
  });
}
