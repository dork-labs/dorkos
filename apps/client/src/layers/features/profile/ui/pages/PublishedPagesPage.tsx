/**
 * Published pages: the pages this agent published, newest change first, with
 * "See all" opening the Pages screen filtered to it (DOR-5780).
 *
 * @module features/profile/ui/pages/PublishedPagesPage
 */
import { PublishedPagesList } from '@/layers/features/published-pages';
import type { ProfilePageContentProps } from './types';

/**
 * This agent's published pages, read by the server's agent filter. Only the
 * owner of the pages sees any.
 */
export function PublishedPagesPage({ member }: ProfilePageContentProps) {
  const agentId = member.agent?.manifestId;
  if (!agentId) return null;
  return (
    <div data-slot="profile-published-pages">
      <PublishedPagesList
        scope={{ kind: 'agent', agentId, name: member.displayName }}
        density="compact"
      />
    </div>
  );
}
