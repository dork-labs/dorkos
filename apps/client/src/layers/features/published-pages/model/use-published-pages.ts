/**
 * The person's published pages (DOR-5302, spec `publish-and-share` §12.2), on
 * `/api/pages`: the list, one page's versions and who opened it, a new version
 * from a page's own source, sharing, and taking one down.
 *
 * @module features/published-pages/model/use-published-pages
 */
import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PageDetail,
  PageListAddInput,
  PageListAddOutput,
  PageOpensPage,
  PageRow,
  PageShareOutput,
  PageUpdateOutput,
} from '@dorkos/shared/publishing-schemas';
import { responseErrorDetails } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { refusalText, shareRefusalText } from '../lib/page-copy';

/** TanStack Query key for the person's published pages. */
const publishedPagesKey = ['published-pages'] as const;

/** The biggest page the server answers, so a list is one call for nearly everyone. */
const PAGE = 200;

/** One room's or one agent's pages, filtered by the server (only the owner gets any). */
export type PagesFilter = { roomId: string } | { agentId: string };

/**
 * Every page on the person's DorkOS Publish account, page after page, or one
 * room's or agent's when `filter` names one. The server does that filtering,
 * never this client: a room member who isn't the owner gets none.
 *
 * Never retried: a refusal such as "no account" is an answer, not a blip, and
 * the screen offers its own Try again.
 *
 * @param filter - A room or an agent, or none for every page.
 */
export function usePublishedPages(filter?: PagesFilter) {
  const transport = useTransport();
  return useQuery<PageRow[]>({
    queryKey: filter ? [...publishedPagesKey, 'list', filter] : publishedPagesKey,
    queryFn: async () => {
      const all: PageRow[] = [];
      let cursor: string | undefined;
      do {
        const page = await transport.listPages({
          limit: PAGE,
          ...filter,
          ...(cursor ? { cursor } : {}),
        });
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

/**
 * One page's versions, newest first, read when `enabled` (its details are open).
 *
 * @param pageId - The page.
 * @param enabled - Whether to read it now.
 */
export function usePublishedPage(pageId: string, enabled: boolean) {
  const transport = useTransport();
  return useQuery<PageDetail>({
    queryKey: [...publishedPagesKey, pageId],
    queryFn: () => transport.getPage(pageId),
    enabled,
    retry: false,
  });
}

/**
 * Who opened one page, newest first: its first page of the log. A page taken
 * down has none.
 *
 * @param pageId - The page.
 * @param enabled - Whether to read it now.
 */
export function usePageOpens(pageId: string, enabled: boolean) {
  const transport = useTransport();
  return useQuery<PageOpensPage>({
    queryKey: [...publishedPagesKey, pageId, 'opens'],
    queryFn: () => transport.pageOpens(pageId, { limit: 50 }),
    enabled,
    retry: false,
  });
}

/** Where the app keeps that DorkOS Publish said sharing by link isn't available yet. */
const linkUnavailableKey = ['published-pages-link-unavailable'] as const;

/**
 * Whether DorkOS Publish has said sharing by link isn't available yet, this
 * session. Nothing asks ahead: the first refusal turns the option off.
 */
export function useLinkUnavailable(): boolean {
  return (
    useQuery<boolean>({
      queryKey: linkUnavailableKey,
      queryFn: () => false,
      initialData: false,
      staleTime: Infinity,
      // Kept for the session, so a closed screen doesn't forget it and offer it again.
      gcTime: Infinity,
    }).data ?? false
  );
}

/**
 * A change to one page: its run, whether it is running, and why it failed.
 *
 * @param change - The call.
 * @param describe - The sentence for a refusal.
 */
function usePageChange<T, A extends unknown[] = []>(
  change: (page: PageRow, ...args: A) => Promise<T>,
  describe: (error: unknown) => string = refusalText
) {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (page: PageRow, ...args: A): Promise<T | null> => {
      setIsPending(true);
      setError(null);
      try {
        return await change(page, ...args);
      } catch (err) {
        setError(describe(err));
        return null;
      } finally {
        setIsPending(false);
        await queryClient.invalidateQueries({ queryKey: publishedPagesKey });
      }
    },
    [change, describe, queryClient]
  );

  return { run, isPending, error, reset: () => setError(null) };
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

/** Which share change: the password on, a new one, the link on, or stop sharing. */
export type ShareChange = 'share' | 'new-password' | 'link' | 'unshare';

/**
 * Share a page by password or by its link, give it a new password, or stop
 * sharing it. A new password comes back in the answer, once; nothing keeps it.
 * A link refusal that says it isn't available yet turns the option off.
 *
 * @param kind - Which change.
 */
export function usePageShare(kind: ShareChange) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const change = useCallback(
    async (page: PageRow): Promise<PageShareOutput> => {
      try {
        return await (kind === 'share'
          ? transport.sharePagePassword(page.pageId)
          : kind === 'new-password'
            ? transport.newPagePassword(page.pageId)
            : kind === 'link'
              ? transport.sharePageLink(page.pageId)
              : transport.unsharePage(page.pageId));
      } catch (error) {
        if (responseErrorDetails(error)?.code === 'link_not_available') {
          queryClient.setQueryData(linkUnavailableKey, true);
        }
        throw error;
      }
    },
    [transport, kind, queryClient]
  );
  return usePageChange(change, shareRefusalText);
}

/**
 * Let one email address, or anyone at one domain, open a page. The server
 * sends the page as it reads it, and reads it again once if it changed.
 */
export function useAddToPageList() {
  const transport = useTransport();
  const change = useCallback(
    (page: PageRow, add: PageListAddInput['add']): Promise<PageListAddOutput> =>
      transport.addToPageList({ pageId: page.pageId, add }),
    [transport]
  );
  return usePageChange(change, shareRefusalText);
}
