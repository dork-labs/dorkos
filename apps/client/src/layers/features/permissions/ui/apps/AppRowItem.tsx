import { useRef } from 'react';
import type { AppRowEntry, AppRows, PermissionState } from '@dorkos/shared/permissions';
import { useConnectorSpending } from '@/layers/entities/connectors';
import { useSetPermission, type PermissionScope } from '@/layers/entities/permissions';
import { PermissionStateSwitch } from '@/layers/shared/ui';
import { dropAppNote } from '../../model/use-app-switch';
import { APP_ROW_LEVEL, APP_ROW_TITLE, NETWORK_STILL_ASKS } from '../../lib/app-rows-view';
import { RUNS_WITHOUT_ASKING, STATE_LABEL } from '../../lib/permission-copy';
import { reportPermissionFailure } from '../../lib/report-failure';
import { ExceptionsChip } from '../ExceptionsChip';
import { AppLink } from './AppLink';
import { AppSpendLine } from './AppSpendLine';

/** Props for {@link AppRowItem}. */
export interface AppRowItemProps {
  /** Which layer the row is shown and written at. */
  scope: PermissionScope;
  /** The app the row belongs to. */
  app: { readonly id: string; readonly label: string };
  row: AppRowEntry;
  /** Devices on the network are let in. */
  networkOpen: AppRows['networkOpen'];
}

/** Where the row's answer comes from, when it isn't the row's own, in words. */
function sourceOf(row: AppRowEntry, appId: string, forAgent: boolean): string | null {
  switch (row.from) {
    case 'agent':
      return 'Set for this agent';
    case 'agent-every-app':
      return appId === 'every' ? 'Set for this agent' : 'From this agent’s Every app';
    case 'everyone':
      return forAgent ? 'Same as everyone' : 'Set on its own';
    case 'everyone-every-app':
      if (appId !== 'every') return 'From Every app';
      return forAgent ? 'Same as everyone' : 'Set on its own';
    case 'preset':
      return null;
  }
}

/**
 * What the row does as its switch shows it. Without a monthly limit every paid run asks, whatever
 * is saved; until the limit is read, a Spend money row shows no choice.
 *
 * @param row - The row.
 * @param limit - The limit: `null` for none, `undefined` until it is read.
 * @param unreadable - The limit couldn't be read, so the row shows what is saved.
 */
function shownChoice(
  row: AppRowEntry,
  limit: string | null | undefined,
  unreadable: boolean
): PermissionState | undefined {
  if (row.kind !== 'spend' || row.shows !== 'allowed' || unreadable) return row.shows;
  if (limit === undefined) return undefined;
  return limit === null ? 'ask' : 'allowed';
}

/**
 * One connected-app row: its switch, where its answer comes from, and what the switch alone can't
 * say. With nothing saved the switch shows the preset's answer, and the line under it says which
 * chats differ.
 *
 * @param props - See {@link AppRowItemProps}.
 */
export function AppRowItem({ scope, app, row, networkOpen }: AppRowItemProps) {
  const item = useRef<HTMLLIElement>(null);
  const write = useSetPermission(scope);
  const spending = useConnectorSpending({ enabled: row.kind === 'spend' });
  const limit = spending.data?.limitMicro;
  const shown = shownChoice(row, limit, spending.isError);
  const forAgent = scope.kind === 'agent';
  const title = APP_ROW_TITLE[row.kind];
  const name = `${app.label}: ${title}`;
  const save = (next: PermissionState | null) => {
    // The note's Undo is for an older change than this one.
    dropAppNote();
    write.mutate(
      {
        kind: 'patch',
        actions: { [row.id]: next },
        surface: forAgent ? 'agent-page' : 'settings',
      },
      { onError: reportPermissionFailure }
    );
  };

  const saved = row.from !== 'preset';
  const source = sourceOf(row, app.id, forAgent);
  const everyone =
    forAgent && row.from.startsWith('agent') && row.everyone
      ? `Everyone: ${STATE_LABEL[row.everyone]}`
      : null;
  const facts = [source, everyone].filter((fact) => fact !== null);
  const allowed = saved && row.shows === 'allowed';
  const risky = row.kind === 'send' || row.kind === 'delete';

  return (
    <li
      ref={item}
      tabIndex={-1}
      className="focus-ring grid grid-cols-1 gap-y-2 rounded-sm py-2.5 @sm:grid-cols-[minmax(0,1fr)_auto] @sm:gap-x-4 @sm:gap-y-0"
      data-testid={`permission-app-row-${row.id}`}
    >
      <p className="min-w-0 text-sm">{title}</p>
      <PermissionStateSwitch
        className="@sm:col-start-2 @sm:row-span-2 @sm:row-start-1 @sm:self-start"
        value={shown}
        aria-label={name}
        busy={write.isPending}
        onChange={(next) => {
          if (next !== shown && next !== row.own) save(next);
        }}
      />
      <div className="text-muted-foreground min-w-0 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {facts.length > 0 ? <p>{facts.join(' · ')}</p> : null}
          {row.level ? <p>{APP_ROW_LEVEL[row.level]}</p> : null}
          {row.level === 'below-full-asks' ? (
            <AppLink
              disabled={write.isPending}
              aria-label={`Allow for them too: ${name}`}
              onClick={() => {
                // The link goes once the row is set, so focus moves to the row first.
                item.current?.focus();
                save('allowed');
              }}
            >
              Allow for them too
            </AppLink>
          ) : null}
          <ExceptionsChip
            areaLabel={name}
            agents={row.differs.map(({ agentId, agentName, state, entryId }) => ({
              agentId,
              agentName,
              state,
              action: entryId,
              area: 'connections',
            }))}
            noteFor={(agent) => (agent.action === row.id ? null : 'every app')}
            Link={AppLink}
          />
          {row.own !== null ? (
            <AppLink
              disabled={write.isPending}
              aria-label={`Reset ${name}`}
              onClick={() => {
                item.current?.focus();
                save(null);
              }}
            >
              Reset
            </AppLink>
          ) : null}
        </div>
        {allowed && (risky || row.kind === 'change') ? <p>{RUNS_WITHOUT_ASKING}</p> : null}
        {allowed && risky && networkOpen ? <p>{NETWORK_STILL_ASKS}</p> : null}
        {row.kind === 'spend' && limit !== undefined ? (
          <AppSpendLine limit={limit} every={app.id === 'every'} row={row} />
        ) : null}
      </div>
    </li>
  );
}
