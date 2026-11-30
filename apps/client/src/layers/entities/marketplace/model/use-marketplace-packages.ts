import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';
import { marketplaceKeys } from '../api/query-keys';
import type { AggregatedPackage } from '@dorkos/shared/marketplace-schemas';

/**
 * Fetch every marketplace package from every enabled source.
 *
 * Browse data is treated as fairly static — staleTime of 60 s means the user
 * can navigate between pages without re-fetching on every mount.
 *
 * @param options - `enabled: false` holds the fetch until a caller needs it.
 */
export function useMarketplacePackages(options?: { enabled?: boolean }) {
  const transport = useTransport();
  return useQuery<AggregatedPackage[]>({
    queryKey: marketplaceKeys.packageList(),
    queryFn: () => transport.listMarketplacePackages(),
    staleTime: 60_000,
    enabled: options?.enabled ?? true,
  });
}
