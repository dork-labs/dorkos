import { FlaskConical } from 'lucide-react';
import { useExperimentEnabledState } from '@/layers/entities/config';
import { PublishedPagesList } from '@/layers/features/published-pages';
import { PUBLISHED_PAGES_EXPERIMENT, useSettingsDeepLink } from '@/layers/shared/model';
import { EmptyState, PageContainer, PageHeading, Skeleton } from '@/layers/shared/ui';

/**
 * Published pages, at `/published-pages` (DOR-5302, spec `publish-and-share`
 * §12.2): the person's pages on DorkOS Publish. An experiment: while it is off
 * the page says where to turn it on.
 */
export function PublishedPagesPage() {
  return (
    <>
      <PageHeading>Published pages</PageHeading>
      <PublishedPagesBody />
    </>
  );
}

/** Every state of the `/published-pages` page below its heading. */
function PublishedPagesBody() {
  const flag = useExperimentEnabledState(PUBLISHED_PAGES_EXPERIMENT);
  const { open: openSettings } = useSettingsDeepLink();

  if (flag.isLoading) {
    return (
      <PageContainer width="wide">
        <Skeleton className="h-24 w-full" />
      </PageContainer>
    );
  }

  if (!flag.enabled) {
    return (
      <EmptyState
        icon={FlaskConical}
        headline="Published pages is off"
        description="Turn it on in Settings → Advanced → Experiments."
        action={{ label: 'Open Experiments', onClick: () => openSettings('experiments') }}
        className="py-12"
      />
    );
  }

  return (
    <PageContainer width="wide">
      <PublishedPagesList />
    </PageContainer>
  );
}
