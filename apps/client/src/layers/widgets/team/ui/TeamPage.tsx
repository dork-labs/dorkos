import { useMemo, useState } from 'react';
import { PageContainer, QueryErrorState } from '@/layers/shared/ui';
import {
  DEFAULT_TEAM_FILTERS,
  filterTeamMembers,
  useTeamRoster,
  type TeamRosterFilters,
} from '@/layers/entities/team';
import { useComputerWords } from '@/layers/entities/config';
import { usePendingRead, useProfileDeepLink } from '@/layers/shared/model';
import { AgentGhostRows } from '@/layers/features/agents-list';
import { TodoPromiseList, rosterNameLookup } from '@/layers/features/todos';
import {
  deriveRelationship,
  identityLinkErrorMessage,
  useSetIdentityLinkedToMe,
} from '@/layers/features/profile';
import type { TodoPromise } from '@dorkos/shared/todo-promise-schemas';
import {
  TeamRosterGrid,
  TeamRosterSkeleton,
  TeamRosterToolbar,
  TeamRosterWarnings,
  WakersOffList,
} from '@/layers/features/team-roster';
import { useWakersOff } from '@/layers/entities/heartbeat';

/** The page driven by something outside it — in practice, the route's search params. */
interface ControlledTeamPageProps {
  /**
   * What the roster is filtered by.
   *
   * The route owns this once `/team` exists: the whole search-param object goes
   * in (extra params ride along untouched) and `onFiltersChange` navigates.
   */
  filters: TeamRosterFilters;
  /** Called with a partial update whenever a control changes. */
  onFiltersChange: (patch: Partial<TeamRosterFilters>) => void;
}

/** The page keeping its own filter state — a test, the playground, no router. */
interface UncontrolledTeamPageProps {
  filters?: never;
  onFiltersChange?: never;
}

/**
 * Controlled or uncontrolled, and never half of each.
 *
 * A union rather than two optional props: passing `filters` without
 * `onFiltersChange` would read from outside and write to state nothing renders,
 * so every control would look broken. The compiler refuses that arrangement
 * instead of the page discovering it at runtime.
 */
export type TeamPageProps = ControlledTeamPageProps | UncontrolledTeamPageProps;

/**
 * The Team page: every person and agent on this install, in one roster.
 *
 * A widget because it composes several features — the cards and controls are
 * `features/team-roster`, the no-agents state is `features/agents-list`, and
 * the roster itself is `entities/team`.
 *
 * Filtering, grouping and search all run over the one payload already in the
 * cache: the roster is bounded by the people and agents on a single machine, so
 * a request per chip would buy nothing and cost a flicker.
 *
 * **The roster is never empty.** With no agents registered, the person reading
 * the page is still on it, so their card renders above the invitation to bring
 * projects in rather than instead of it.
 */
export function TeamPage({ filters, onFiltersChange }: TeamPageProps) {
  const [ownFilters, setOwnFilters] = useState<TeamRosterFilters>(DEFAULT_TEAM_FILTERS);
  const activeFilters = filters ?? ownFilters;

  // Keyed on `filters`, the same prop the read above is keyed on, so reads and
  // writes can never disagree about who owns the state. The union makes the
  // other branch unreachable from TypeScript, and this keeps it unreachable at
  // runtime for a caller that got there through a cast.
  const patchFilters = (patch: Partial<TeamRosterFilters>) => {
    if (filters !== undefined) onFiltersChange(patch);
    else setOwnFilters((current) => ({ ...current, ...patch }));
  };

  // The roster rows this page draws ARE the drawer's own id space, so a card
  // hands its `member.id` straight over with nothing to map.
  const { open: openProfile } = useProfileDeepLink();
  const computer = useComputerWords();
  // Owned here rather than inside the card: a card that could mutate the roster
  // is a card that has opinions about it, which is the same reason `owner` and
  // `ownedAgentCount` are resolved by the caller.
  const setLinkedToMe = useSetIdentityLinkedToMe();
  const { data, isLoading: isFetchingRoster, isError, refetch } = useTeamRoster();
  // Every schedule and heartbeat that cannot wake, so none goes unnoticed (DOR-3641).
  const wakersOff = useWakersOff();
  // "The read has not settled" is not "there is nobody" (DOR-1419) — without
  // this the grid below renders "Nobody to show yet." for a beat before the real
  // roster lands. Why `isLoading` cannot answer that on its own is in
  // `usePendingRead`.
  const isLoading = usePendingRead(isFetchingRoster);
  const roster = useMemo(() => data?.members ?? [], [data]);
  const visible = useMemo(() => filterTeamMembers(roster, activeFilters), [roster, activeFilters]);
  const people = useMemo(() => roster.filter((member) => member.kind === 'human'), [roster]);
  const hasAgents = roster.some((member) => member.kind === 'agent');
  const nameOf = useMemo(() => rosterNameLookup(roster), [roster]);
  // You can change your own agents' to-dos (and DorkBot's), never someone
  // else's: the same rule the profile uses for its controls.
  const canChange = useMemo(() => {
    const yours = new Set(
      roster
        .filter((member) => {
          const relationship = deriveRelationship(member, roster);
          return relationship === 'managed' || relationship === 'system';
        })
        .flatMap((member) => (member.agent?.manifestId ? [member.agent.manifestId] : []))
    );
    return (todoPromise: TodoPromise) => yours.has(todoPromise.agentId);
  }, [roster]);
  // Whether a control is hiding anyone. "Nothing matched" and "there is nobody
  // here" are different facts, and one of them is a lie when a filter is on.
  const isNarrowed =
    activeFilters.kind !== 'all' ||
    activeFilters.owner !== undefined ||
    (activeFilters.q ?? '') !== '';

  if (isError) {
    return (
      <QueryErrorState
        className="h-full"
        title="Couldn’t load your team"
        description="The DorkOS server didn’t answer. Check that it’s running."
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <PageContainer width="full" className="flex flex-col gap-4">
      <TeamRosterWarnings warnings={data?.warnings} />
      <TeamRosterToolbar filters={activeFilters} onFiltersChange={patchFilters} people={people} />
      {/* The skeleton replaces only the roster below the toolbar — the same
          shape `PackageGrid` uses for `PackageLoadingSkeleton` — so the
          toolbar and warnings slot stay mounted through the load and nothing
          above the roster appears out from under it (DOR-1752 finding 6.5).
          An early return here, before the toolbar, would remount it once the
          roster lands and everything below it would jump. */}
      {isLoading ? (
        <TeamRosterSkeleton />
      ) : visible.length > 0 ? (
        <TeamRosterGrid
          members={visible}
          roster={roster}
          grouped={activeFilters.group === 'manager'}
          computerPhrase={computer.phrase}
          onSelectOwner={(ownerId) => patchFilters({ owner: ownerId })}
          onOpenProfile={openProfile}
          onSetLinkedToMe={(memberId, linked) => setLinkedToMe.mutate({ memberId, linked })}
          // Scoped to the row that was pressed by reading the mutation's own
          // `variables`, which is what one shared mutation can say about which
          // of many rows it is currently answering for.
          identityLinkState={{
            ...(setLinkedToMe.isPending && setLinkedToMe.variables
              ? { pendingId: setLinkedToMe.variables.memberId }
              : {}),
            ...(setLinkedToMe.isError && setLinkedToMe.variables
              ? {
                  errorId: setLinkedToMe.variables.memberId,
                  errorMessage: identityLinkErrorMessage(
                    setLinkedToMe.error,
                    setLinkedToMe.variables.linked
                  ),
                }
              : {}),
          }}
        />
      ) : (
        <p className="text-muted-foreground py-8 text-center text-sm">
          {isNarrowed ? 'Nobody here matches that.' : 'Nobody to show yet.'}
        </p>
      )}
      {/* Below the roster, never instead of it — and only when there is a
          roster to be below. A truly empty payload means the roster could not
          be read (the banner above says so), and inviting someone to import
          projects would be answering a question they did not ask with a button
          that cannot help. Held back while loading too, so it cannot flash on
          before the real roster says whether there are agents at all. */}
      {!isLoading && roster.length > 0 && !hasAgents && (
        <div className="flex justify-center py-6">
          <AgentGhostRows />
        </div>
      )}
      {!isLoading && <WakersOffList wakers={wakersOff.data?.wakers ?? []} />}
      {/* Every agent's promises, readable by everyone (spec `heartbeats` §12).
          Below the roster, and only once there are agents to have promised. */}
      {!isLoading && hasAgents && (
        <section aria-labelledby="team-todo-promises" className="flex flex-col gap-2 pt-2">
          <h2 id="team-todo-promises" className="text-sm font-medium">
            To-dos
          </h2>
          <TodoPromiseList nameOf={nameOf} canChange={canChange} />
        </section>
      )}
    </PageContainer>
  );
}
