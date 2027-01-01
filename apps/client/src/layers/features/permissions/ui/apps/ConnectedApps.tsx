import { useId, type ReactNode } from 'react';
import { SKIP_WAIT_ID, type AppRows } from '@dorkos/shared/permissions';
import { useSetPermission, type PermissionScope } from '@/layers/entities/permissions';
import { appRoutes } from '@/layers/shared/lib';
import { useSafeNavigate } from '@/layers/shared/model';
import { Button, Label, Switch } from '@/layers/shared/ui';
import type { RowDisclosure } from '../../model/use-open-rows';
import {
  WAIT_DESCRIPTION,
  WAIT_LABEL,
  WAIT_OFF,
  everyApp,
  listedAccounts,
  ownRowCount,
  showsWait,
  visibleAppRows,
} from '../../lib/app-rows-view';
import type { ListFilter } from '../../lib/permission-list-view';
import { reportPermissionFailure } from '../../lib/report-failure';
import { RowLink } from '../RowShell';
import { AppRow } from './AppRow';

/** More accounts than this fold under "Show all 12". */
const FOLD_ACCOUNTS_OVER = 6;

/** Whether every account shows, and how to change that. The list keeps it, so a filter doesn't. */
export interface AccountFold {
  all: boolean;
  onShowAll: (all: boolean) => void;
}

/** The one switch for the 60 seconds an Allowed high-risk action waits. Everyone's only. */
function WaitSwitch({ waits }: { waits: boolean }) {
  const id = useId();
  const write = useSetPermission({ kind: 'default' });
  return (
    <div className="@container" data-testid="permission-app-wait">
      <div className="flex items-start justify-between gap-4 @sm:pl-6">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id} className="text-sm font-medium">
            {WAIT_LABEL}
          </Label>
          <div id={`${id}-about`} className="text-muted-foreground text-sm">
            <p>{WAIT_DESCRIPTION}</p>
            {waits ? null : <p>{WAIT_OFF}</p>}
          </div>
        </div>
        <Switch
          id={id}
          aria-describedby={`${id}-about`}
          checked={waits}
          disabled={write.isPending}
          onCheckedChange={(next) =>
            write.mutate(
              {
                kind: 'patch',
                actions: { [SKIP_WAIT_ID]: next ? null : 'allowed' },
                surface: 'settings',
              },
              { onError: reportPermissionFailure }
            )
          }
        />
      </div>
    </div>
  );
}

/** Said in place of the rows while nothing is connected. */
function NoApps() {
  const navigate = useSafeNavigate();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm">No apps connected yet.</p>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => void navigate?.({ ...appRoutes.connections() })}
      >
        Connect an app
      </Button>
    </div>
  );
}

/**
 * The Connected apps group, as the list's own rows: Every app, each connected account, and the wait.
 * A filter leaves out what doesn't match and folds nothing.
 *
 * @param input - The server's rows, whose they are, what narrows the list, and which are open.
 * @returns The rows, empty when a filter left none.
 */
export function connectedAppRows({
  apps,
  scope,
  who,
  filter,
  rowFor,
  fold,
}: {
  apps: AppRows;
  scope: PermissionScope;
  /** Whose they are, in words: an agent's name, or "everyone". */
  who: string;
  filter: ListFilter;
  rowFor: (id: string, openWhileFiltered: boolean) => RowDisclosure;
  fold: AccountFold;
}): ReactNode[] {
  const filtered = filter.onlyChanges || filter.query.trim() !== '';
  const accounts = listedAccounts(apps);
  if (accounts.length === 0 && ownRowCount(everyApp(apps)) === 0) {
    const waitOff = showsWait(apps, filter) && !apps.waits && scope.kind === 'default';
    return [
      filtered ? null : <NoApps key="none" />,
      waitOff ? <WaitSwitch key="wait" waits={false} /> : null,
    ].filter((row) => row !== null);
  }
  const folds = !filtered && accounts.length > FOLD_ACCOUNTS_OVER;
  const shown =
    folds && !fold.all
      ? accounts.filter((app, at) => at < FOLD_ACCOUNTS_OVER || ownRowCount(app) > 0)
      : accounts;
  const rows: ReactNode[] = [everyApp(apps), ...shown].flatMap((app) => {
    const visible = visibleAppRows(app, filter);
    return visible
      ? [
          <AppRow
            key={app.id}
            {...rowFor(`app-${app.id}`, true)}
            app={app}
            rows={visible}
            scope={scope}
            who={who}
            networkOpen={apps.networkOpen}
          />,
        ]
      : [];
  });
  if (folds && (fold.all || shown.length < accounts.length)) {
    rows.push(
      <RowLink
        key="fold"
        aria-expanded={fold.all}
        onClick={() => fold.onShowAll(!fold.all)}
        className="justify-start"
      >
        {fold.all ? 'Show fewer' : `Show all ${accounts.length}`}
      </RowLink>
    );
  }
  if (scope.kind === 'default' && showsWait(apps, filter)) {
    rows.push(<WaitSwitch key="wait" waits={apps.waits} />);
  }
  return rows;
}
