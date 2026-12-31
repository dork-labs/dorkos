import { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { PublishedPagesList, type PagesScope } from '@/layers/features/published-pages';
import { TransportProvider } from '@/layers/shared/model';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const WRITER = { agentId: 'agent-writer', name: 'Writer' };
const OPS = { agentId: 'agent-ops', name: 'Ops' };

/** One page, private unless a way in is given. */
function page(over: Partial<PageRow> & Pick<PageRow, 'pageId' | 'title'>): PageRow {
  return {
    ref: `dork:page:${over.pageId}`,
    link: `https://pages.example.test/p/${over.pageId}`,
    waysIn: { list: false, password: false, link: false },
    newestVersion: 1,
    pinnedVersion: null,
    shownVersion: 1,
    shownDigest: 'a'.repeat(64),
    passwordGeneration: 0,
    createdAt: ago(24 * 30),
    lastChangedAt: ago(1),
    publisher: WRITER,
    room: null,
    kind: 'doc',
    ...over,
  };
}

const PAGES: PageRow[] = [
  page({
    pageId: 'q1-plan',
    title: 'Q1 launch plan, draft for review',
    room: { roomId: 'room-launch', name: '#launch-q1' },
    waysIn: { list: false, password: true, link: false },
    lastChangedAt: ago(2),
  }),
  page({ pageId: 'pricing', title: 'Pricing page prototype', kind: 'site', lastChangedAt: ago(5) }),
  page({
    pageId: 'interview',
    title:
      'Interview notes: onboarding friction, round two with a very long title that has to truncate',
    room: { roomId: 'room-research', name: '#research' },
    waysIn: { list: true, password: false, link: false },
    lastChangedAt: ago(24 * 3),
  }),
  page({
    pageId: 'changelog',
    title: 'Changelog 0.158',
    kind: 'site',
    room: { roomId: 'room-releases', name: '#releases' },
    waysIn: { list: false, password: false, link: true },
    newestVersion: 5,
    pinnedVersion: 4,
    shownVersion: 4,
    lastChangedAt: ago(24 * 4),
  }),
  page({
    pageId: 'checklist',
    title: 'Launch checklist',
    kind: 'site',
    publisher: OPS,
    room: { roomId: 'room-launch', name: '#launch-q1' },
    lastChangedAt: ago(24 * 5),
  }),
  page({ pageId: 'brand', title: 'Brand guidelines v2', lastChangedAt: ago(24 * 12) }),
  page({ pageId: 'roadmap', title: 'Roadmap notes', lastChangedAt: ago(24 * 20) }),
  page({
    pageId: 'offsite',
    title: 'Team offsite agenda',
    // From before attribution: no publisher, and no record of its kind.
    publisher: null,
    kind: null,
    lastChangedAt: ago(24 * 40),
  }),
];

/** The two publishers, so their rows wear their faces. */
const MEMBERS = [
  { id: WRITER.agentId, kind: 'agent', displayName: 'Writer', emoji: '✍️', color: '#e8a87c' },
  { id: OPS.agentId, kind: 'agent', displayName: 'Ops', emoji: '🛠️', color: '#8fbfa8' },
] as unknown as TeamMember[];

type State = 'ready' | 'loading' | 'error' | 'no-account' | 'not-enabled' | 'plan-needed';

/** Why the server refuses in each state that can't publish. */
const REFUSED: Partial<Record<State, string>> = {
  'no-account': 'no_account',
  'not-enabled': 'no_account',
  'plan-needed': 'plan_required',
};

/**
 * A transport whose page list answers from `pages` (by room or agent when asked,
 * as the server would), never, or with an error.
 */
function pagesTransport(pages: PageRow[], state: State): Transport {
  const base = createPlaygroundTransport();
  return new Proxy(base, {
    get: (target, prop, receiver) => {
      if (prop === 'listPages') {
        return async (query: { roomId?: string; agentId?: string } = {}) => {
          if (state === 'loading') return new Promise(() => {});
          if (state === 'error') throw new Error('DorkOS Publish didn’t answer.');
          const reason = REFUSED[state];
          if (reason) {
            throw Object.assign(new Error('Publishing is unavailable.'), {
              status: 503,
              code: 'publishing_unavailable',
              body: { reason },
            });
          }
          const items = pages.filter(
            (p) =>
              (!query.roomId || p.room?.roomId === query.roomId) &&
              (!query.agentId || p.publisher?.agentId === query.agentId)
          );
          return { items, nextCursor: null };
        };
      }
      if (prop === 'getCloudStatus') {
        return async () => ({
          linked: state === 'not-enabled' || state === 'plan-needed',
          accountLabel: null,
          lastHeartbeatAt: null,
        });
      }
      if (prop === 'getTeamRoster') {
        return async () => ({ ...(await target.getTeamRoster()), members: MEMBERS });
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** One state of the list: its own cache and transport. */
function Demo({
  testId,
  pages = PAGES,
  state = 'ready',
  scope,
  density,
}: {
  testId: string;
  pages?: PageRow[];
  state?: State;
  scope?: PagesScope;
  density?: 'full' | 'compact';
}) {
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    []
  );
  const transport = useMemo(() => pagesTransport(pages, state), [pages, state]);
  return (
    <ShowcaseDemo responsive>
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <div data-testid={testId} className="w-full">
            <PublishedPagesList scope={scope} density={density} />
          </div>
        </TransportProvider>
      </QueryClientProvider>
    </ShowcaseDemo>
  );
}

/** The one Published pages list in each place it renders, and each state it has. */
export function PublishedPagesShowcases() {
  return (
    <PlaygroundSection
      title="Published pages list"
      description="One list in three places: every page with filters on the Pages screen, a room's Pages tab, and an agent's profile. Rows name who published a page, where, and who can open it."
    >
      <ShowcaseLabel>Pages screen: full, with filters</ShowcaseLabel>
      <Demo testId="pages-full" />
      <ShowcaseLabel>Room tab: compact, published here</ShowcaseLabel>
      <Demo testId="pages-room" scope={{ kind: 'room', roomId: 'room-launch' }} density="compact" />
      <ShowcaseLabel>Agent profile: compact, at most five, then See all</ShowcaseLabel>
      <Demo
        testId="pages-agent"
        scope={{ kind: 'agent', agentId: WRITER.agentId, name: 'Writer' }}
        density="compact"
      />
      <ShowcaseLabel>Loading</ShowcaseLabel>
      <Demo testId="pages-loading" state="loading" />
      <ShowcaseLabel>No pages yet</ShowcaseLabel>
      <Demo testId="pages-empty" pages={[]} />
      <ShowcaseLabel>No account linked yet</ShowcaseLabel>
      <Demo testId="pages-no-account" state="no-account" />
      <ShowcaseLabel>Linked, but publishing isn’t on: the email isn’t confirmed</ShowcaseLabel>
      <Demo testId="pages-not-enabled" state="not-enabled" />
      <ShowcaseLabel>The account needs a plan</ShowcaseLabel>
      <Demo testId="pages-plan-needed" state="plan-needed" />
      <ShowcaseLabel>A room with none</ShowcaseLabel>
      <Demo
        testId="pages-room-empty"
        pages={[]}
        scope={{ kind: 'room', roomId: 'room-launch' }}
        density="compact"
      />
      <ShowcaseLabel>DorkOS Publish didn’t answer</ShowcaseLabel>
      <Demo testId="pages-error" state="error" />
    </PlaygroundSection>
  );
}
