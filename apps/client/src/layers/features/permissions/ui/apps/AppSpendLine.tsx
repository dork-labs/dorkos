import { spendLimitMoney } from '@dorkos/shared/connector-spending';
import type { AppRowEntry } from '@dorkos/shared/permissions';
import { appRoutes } from '@/layers/shared/lib';
import { useSafeNavigate } from '@/layers/shared/model';
import { AppLink } from './AppLink';

/** Props for {@link AppSpendLine}. */
export interface AppSpendLineProps {
  /** The monthly limit in micro-units, or `null` for none. */
  limit: string | null;
  /** The row is Every app's, where the one limit is shown. */
  every: boolean;
  /** The Spend money row. */
  row: Pick<AppRowEntry, 'own' | 'shows'>;
}

/** What the line says, or `null` for no line. */
function spendWords({ limit, every, row }: AppSpendLineProps): string | null {
  if (limit !== null) return every ? `Limit: ${spendLimitMoney(limit)} a month in total` : null;
  if (row.shows !== 'allowed') return null;
  return row.own === 'allowed'
    ? 'Asks until you set a limit. Its own choice is Allowed.'
    : 'Asks every time until you set a limit.';
}

/**
 * The monthly limit under a Spend money row. The limit is one for all apps, so only Every app names
 * it. Without one, a row that would be Allowed says it asks until there is one.
 *
 * @param props - See {@link AppSpendLineProps}.
 */
export function AppSpendLine(props: AppSpendLineProps) {
  const navigate = useSafeNavigate();
  const words = spendWords(props);
  if (words === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4">
      <p>{words}</p>
      <AppLink
        onClick={() =>
          void navigate?.({ ...appRoutes.connections(), search: { section: 'spending-limit' } })
        }
      >
        {props.limit === null ? 'Set a limit' : 'Change limit'}
      </AppLink>
    </div>
  );
}
