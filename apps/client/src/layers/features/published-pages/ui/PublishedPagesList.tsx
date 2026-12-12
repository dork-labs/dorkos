import { CloudOff, Globe } from 'lucide-react';
import { EmptyState, QueryErrorState, Skeleton } from '@/layers/shared/ui';
import { NO_ANSWER, unavailableText } from '../lib/page-copy';
import { usePublishedPages } from '../model/use-published-pages';
import { PublishedPageRow } from './PublishedPageRow';

/**
 * Every page on the person's DorkOS Publish account, one row each (spec
 * `publish-and-share` §12.2). Says plainly when there are none, when this
 * install can't publish, and when DorkOS Publish didn't answer.
 */
export function PublishedPagesList() {
  const { data: pages, error, isError, isFetching, isLoading, refetch } = usePublishedPages();

  if (isLoading) {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (isError) {
    const unavailable = unavailableText(error);
    if (unavailable) {
      return (
        <EmptyState
          icon={CloudOff}
          headline="Can’t show published pages"
          description={unavailable}
          className="py-12"
        />
      );
    }
    return (
      <QueryErrorState
        title="Couldn’t load published pages"
        description={NO_ANSWER}
        onRetry={() => void refetch()}
        isRetrying={isFetching}
        className="py-12"
      />
    );
  }

  if (!pages || pages.length === 0) {
    return (
      <EmptyState
        icon={Globe}
        headline="No published pages yet."
        description="Ask an agent to publish a doc or a folder of web files."
        className="py-12"
      />
    );
  }

  return (
    <ul className="space-y-2" aria-label="Published pages">
      {pages.map((page) => (
        <PublishedPageRow key={page.pageId} page={page} />
      ))}
    </ul>
  );
}
