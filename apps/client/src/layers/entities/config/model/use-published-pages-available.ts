/**
 * Whether this install can show published pages at all (DOR-5779, DOR-5780).
 *
 * @module entities/config/model/use-published-pages-available
 */
import { useQuery } from '@tanstack/react-query';
import { responseErrorDetails } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { usePublishedPagesState } from './use-experiment-enabled';

/** TanStack Query key for the person's published pages. Everything read about them sits under it. */
export const publishedPagesKey = ['published-pages'] as const;

/**
 * Whether published pages can show: the feature is on and DorkOS Publish
 * answers with an account. A room's Pages tab and an agent's Published pages
 * row show only then, so nobody opens a place that can only say it can't.
 * Unknown (still asking) reads as no.
 */
export function usePublishedPagesAvailable(): boolean {
  const transport = useTransport();
  const flag = usePublishedPagesState();
  const probe = useQuery({
    // Under the published pages key, so a change to any page asks again.
    queryKey: [...publishedPagesKey, 'available'],
    queryFn: () => transport.listPages({ limit: 1 }),
    enabled: flag.enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
  if (!flag.enabled || probe.isPending) return false;
  return responseErrorDetails(probe.error)?.code !== 'publishing_unavailable';
}
