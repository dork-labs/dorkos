/**
 * The person's published pages (DOR-5302, spec `publish-and-share` §12.2), on
 * `/api/pages`: the list, a new version from a page's own source, and taking
 * one down.
 *
 * @module features/published-pages/model/use-published-pages
 */
import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PageRow, PageUpdateOutput } from '@dorkos/shared/publishing-schemas';
import { useTransport } from '@/layers/shared/model';
import { refusalText } from '../lib/page-copy';

/** TanStack Query key for the person's published pages. */
export const publishedPagesKey = ['published-pages'] as const;

/** The biggest page the server answers, so a list is one call for nearly everyone. */
const PAGE = 200;

/**
 * Every page on the person's DorkOS Publish account, page after page.
 *
 * Never retried: a refusal such as "no account" is an answer, not a blip, and
 * the screen offers its own Try again.
 */
export function usePublishedPages() {
  const transport = useTransport();
  return useQuery<PageRow[]>({
    queryKey: publishedPagesKey,
    queryFn: async () => {
      const all: PageRow[] = [];
      let cursor: string | undefined;
      do {
        const page = await transport.listPages({ limit: PAGE, ...(cursor ? { cursor } : {}) });
        all.push(...page.items);
        // A cursor that repeats would read the same page forever; stop instead.
        cursor = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : undefined;
      } while (cursor);
      return all;
    },
    retry: false,
    staleTime: 30_000,
  });
}

/** A change to one page: its run, whether it is running, and why it failed. */
function usePageChange<T>(change: (page: PageRow) => Promise<T>) {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (page: PageRow): Promise<T | null> => {
      setIsPending(true);
      setError(null);
      try {
        return await change(page);
      } catch (err) {
        setError(refusalText(err));
        return null;
      } finally {
        setIsPending(false);
        await queryClient.invalidateQueries({ queryKey: publishedPagesKey });
      }
    },
    [change, queryClient]
  );

  return { run, isPending, error };
}

/**
 * Publish a new version of a page from the files it was published from. Reads
 * what the new version would hold first, then sends that list's digest with
 * the page as the list last showed it, so a page changed in between is
 * refused rather than overwritten.
 */
export function useUpdatePage() {
  const transport = useTransport();
  const change = useCallback(
    async (page: PageRow): Promise<PageUpdateOutput> => {
      const preview = await transport.previewPageUpdate(page.pageId);
      return transport.updatePage({
        pageId: page.pageId,
        expectDigest: preview.digest,
        expect: {
          waysIn: page.waysIn,
          newestVersion: page.newestVersion,
          pinnedVersion: page.pinnedVersion,
          shownDigest: page.shownDigest,
          passwordGeneration: page.passwordGeneration,
        },
      });
    },
    [transport]
  );
  return usePageChange(change);
}

/** Take a page down: its link stops working and its files are deleted. Resolves `true` once gone. */
export function useTakeDownPage() {
  const transport = useTransport();
  const change = useCallback(
    async (page: PageRow): Promise<true> => {
      await transport.takeDownPage(page.pageId);
      return true;
    },
    [transport]
  );
  return usePageChange(change);
}
