import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { AppRows, PermissionActionEntry } from '@dorkos/shared/permissions';
import {
  useAgentPermissions,
  usePermissions,
  type PermissionScope,
} from '@/layers/entities/permissions';
import { Button, FieldCard, FieldCardContent, Input, Skeleton } from '@/layers/shared/ui';
import { useFocusFallback } from '../model/use-focus-fallback';
import { useOpenRows, type RowDisclosure } from '../model/use-open-rows';
import { FILES_DESCRIPTION, FILES_LABEL } from '../lib/permission-copy';
import {
  changesWithoutRow,
  filesChangeCount,
  groupAreas,
  matchesQuery,
  ownSettings,
  visibleActions,
  type ListedArea,
  type OwnSettings,
} from '../lib/permission-list-view';
import { AgentAreaRow, DefaultAreaRow } from './AreaRows';
import { connectedAppRows } from './apps/ConnectedApps';
import { AgentFilesAndCommandsRow } from './FilesAndCommandsRow';
import { AgentOutsideTextRow } from './OutsideTextRow';

/** Props for {@link PermissionList}. */
export interface PermissionListProps {
  /** Which layer the list shows and writes: everyone, or one agent. */
  scope: PermissionScope;
  /** Show only what was changed from the preset. Everyone's list only. */
  onlyChanges?: boolean;
  /**
   * Everyone's Files & commands row. Settings owns its write, so the page draws
   * it and the list gives it its place. An agent's list draws its own.
   */
  renderFiles?: (row: RowDisclosure) => ReactNode;
}

/** What one area's row needs from the list. */
interface ListedRow<T> extends RowDisclosure {
  area: T;
  actions: readonly PermissionActionEntry[];
  own: OwnSettings;
  filtered: boolean;
}

/** One group of rows under its heading. Renders nothing when a filter left it empty. */
function RowGroup({
  title,
  level,
  children,
}: {
  title: string;
  level: 3 | 4;
  children: ReactNode[];
}) {
  const headingId = useId();
  const Heading = level === 3 ? 'h3' : 'h4';
  if (!children.some(Boolean)) return null;
  return (
    <section className="space-y-2" aria-labelledby={headingId}>
      <Heading id={headingId} className="text-muted-foreground text-xs font-medium">
        {title}
      </Heading>
      <FieldCard>
        <FieldCardContent>{children}</FieldCardContent>
      </FieldCard>
    </section>
  );
}

/**
 * The search box and the groups under it, the same for either layer. The
 * search is never saved.
 */
function GroupedRows<T extends ListedArea & { kind: string }>({
  areas,
  apps,
  scope,
  who = 'everyone',
  own,
  headingLevel,
  onlyChanges = false,
  filesChanged = false,
  renderFiles,
  renderArea,
}: {
  /** Every area, in the server's order. */
  areas: readonly T[];
  /** The connected-app rows; a server without them sends none. */
  apps: AppRows | undefined;
  scope: PermissionScope;
  /** Whose list it is, in words: an agent's name, or everyone. */
  who?: string;
  own: OwnSettings;
  headingLevel: 3 | 4;
  onlyChanges?: boolean;
  /** Files & commands is one of the changes. */
  filesChanged?: boolean;
  renderFiles?: ((row: RowDisclosure) => ReactNode) | undefined;
  renderArea: (row: ListedRow<T>) => ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [allAccounts, setAllAccounts] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  // Resetting a row under "Show changes" takes the row away, and its focus with it.
  const focusFallback = useFocusFallback(search);
  const searching = query.trim() !== '';
  const filtered = searching || onlyChanges;
  const rowFor = useOpenRows(filtered ? `${onlyChanges ? 'changes' : 'all'}:${query.trim()}` : '');

  // An area can have no fixed actions (Reach & secrets is reached through a
  // setting's own input), and it still shows: its state decides what those calls do.
  const groups = groupAreas(areas.filter((area) => area.kind === 'state'));
  const rows = (group: readonly T[]) =>
    group.map((area) => {
      const actions = visibleActions(area, own, { query, onlyChanges });
      return actions === null
        ? null
        : renderArea({
            ...rowFor(area.id, searching || actions.length > 0),
            area,
            actions,
            own,
            filtered,
          });
    });
  const showFiles =
    renderFiles !== undefined &&
    (!onlyChanges || filesChanged) &&
    (!searching || matchesQuery(`${FILES_LABEL} ${FILES_DESCRIPTION}`, query));

  const everyday = rows(groups.everyday);
  const setup = [
    showFiles ? <Fragment key="files">{renderFiles(rowFor('files', searching))}</Fragment> : null,
    ...rows(groups.setup),
  ];
  const connected = apps
    ? connectedAppRows({
        apps,
        scope,
        who,
        filter: { query, onlyChanges },
        rowFor,
        fold: { all: allAccounts, onShowAll: setAllAccounts },
      })
    : [];
  const nothingFound = searching && ![...everyday, ...connected, ...setup].some(Boolean);

  return (
    <div className="space-y-4" {...focusFallback}>
      <div>
        <div className="relative">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-(--size-icon-sm) -translate-y-1/2"
            aria-hidden
          />
          <Input
            ref={search}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // Escape clears the search first, and only an empty one lets Settings close.
            {...(query ? { 'data-keeps-escape': '' } : {})}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) setQuery('');
            }}
            className="pl-9"
            aria-label="Find an action"
            placeholder="Find an action"
          />
        </div>
        {/* Always in the page, so a screen reader hears the words arrive. */}
        <div role="status">
          {nothingFound ? (
            <p className="pt-6 text-center text-sm">No actions match “{query.trim()}”.</p>
          ) : null}
        </div>
        {nothingFound ? (
          <div className="pt-2 pb-6 text-center">
            <Button size="sm" variant="ghost" onClick={() => setQuery('')}>
              Clear search
            </Button>
          </div>
        ) : null}
      </div>
      <RowGroup title="Everyday work" level={headingLevel}>
        {everyday}
      </RowGroup>
      <RowGroup title="Connected apps" level={headingLevel}>
        {connected}
      </RowGroup>
      <RowGroup title="Setup and tools" level={headingLevel}>
        {setup}
      </RowGroup>
    </div>
  );
}

/**
 * Every permission area, for one layer: the defaults everyone follows, or one
 * agent's own settings on top of them. The rows come from the server's list, in
 * groups, and start closed; a search opens what it finds. An agent's list
 * starts with its Outside text row; the default layer's has its own place on the
 * Settings page. When a refresh fails, the last answer stays under the error.
 *
 * @param props - See {@link PermissionListProps}.
 */
export function PermissionList({ scope, onlyChanges = false, renderFiles }: PermissionListProps) {
  const overview = usePermissions();
  const agent = useAgentPermissions(scope.kind === 'agent' ? scope.agentId : undefined);

  if (scope.kind === 'default') {
    const { data } = overview;
    const failed = overview.isError ? (
      <p className="text-muted-foreground text-sm">Couldn’t read the permissions.</p>
    ) : null;
    if (!data) return failed ?? <Skeleton className="h-20 w-full" />;
    const unlisted = onlyChanges ? changesWithoutRow(data) : 0;
    return (
      <div className="space-y-4" data-testid="permission-list-default">
        {failed}
        <GroupedRows
          areas={data.areas}
          apps={data.apps}
          scope={scope}
          own={ownSettings(data.defaults)}
          headingLevel={4}
          onlyChanges={onlyChanges}
          filesChanged={filesChangeCount(data.filesAndCommands) > 0}
          renderFiles={renderFiles}
          renderArea={(row) => <DefaultAreaRow key={row.area.id} {...row} overview={data} />}
        />
        {unlisted > 0 ? (
          <p className="text-muted-foreground text-sm">
            {unlisted === 1 ? '1 change has no row here.' : `${unlisted} changes have no row here.`}
          </p>
        ) : null}
      </div>
    );
  }

  const { data } = agent;
  const failed = agent.isError ? (
    <p className="text-muted-foreground text-sm">Couldn’t read this agent’s permissions.</p>
  ) : null;
  if (!data) return failed ?? <Skeleton className="h-20 w-full" />;
  return (
    // Keyed by the agent, so the search, open rows and their order start fresh for each.
    <div key={scope.agentId} className="space-y-4" data-testid="permission-list-agent">
      {failed}
      <AgentOutsideTextRow agentId={scope.agentId} />
      <GroupedRows
        areas={data.areas}
        apps={data.apps}
        scope={scope}
        who={data.agentName}
        own={ownSettings(data.overrides)}
        headingLevel={3}
        renderFiles={(row) => (
          <AgentFilesAndCommandsRow
            {...row}
            agentId={scope.agentId}
            agentName={data.agentName}
            files={data.filesAndCommands}
          />
        )}
        renderArea={(row) => (
          <AgentAreaRow
            key={row.area.id}
            {...row}
            agentId={scope.agentId}
            agentName={data.agentName}
          />
        )}
      />
    </div>
  );
}
