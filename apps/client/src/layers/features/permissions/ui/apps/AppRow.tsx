import { useRef } from 'react';
import type { AppRowEntry } from '@dorkos/shared/permissions';
import type { PermissionScope } from '@/layers/entities/permissions';
import { cn } from '@/layers/shared/lib';
import { PermissionStateSwitch } from '@/layers/shared/ui';
import { useAppSwitch } from '../../model/use-app-switch';
import type { RowDisclosure } from '../../model/use-open-rows';
import {
  APP_ROW_LEVEL,
  FULL_ASKS_LESS,
  TWO_ROWS,
  TWO_ROWS_LIKE,
  appDescription,
  ownRowCount,
  rowsSet,
  sharedChoice,
  switchedRows,
  type ListedApp,
} from '../../lib/app-rows-view';
import { STATE_LABEL } from '../../lib/permission-copy';
import { RowShell } from '../RowShell';
import { AllowAppDialog } from './AllowAppDialog';
import { AppLink } from './AppLink';
import { AppRowItem } from './AppRowItem';

/** Props for {@link AppRow}. */
export interface AppRowProps extends RowDisclosure {
  app: ListedApp;
  /** The rows to show: all of them, or what a filter left. */
  rows: readonly AppRowEntry[];
  /** Which layer it is shown and written at. */
  scope: PermissionScope;
  /** Whose choices they are, in words: an agent's name, or "everyone". */
  who: string;
  /** Devices on the network are let in. */
  networkOpen: boolean;
}

/**
 * One app that opens to its rows. Its own switch sets all of them but Spend money, and shows a
 * choice only while they share one.
 *
 * @param props - See {@link AppRowProps}.
 */
export function AppRow({ app, rows, scope, who, networkOpen, open, onOpenChange }: AppRowProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { pick, saving, step } = useAppSwitch(app, scope);
  const own = ownRowCount(app);
  const covered = switchedRows(app);
  const choice = sharedChoice(covered);
  const someAsk =
    !open && choice === 'allowed' && covered.some((row) => row.level === 'below-full-asks');
  const fullAsksLess =
    !open &&
    choice === 'ask' &&
    covered.some((row) => row.level === 'full-runs' || row.level === 'full-asks-when-risky');
  return (
    <>
      <RowShell
        open={open}
        onOpenChange={onOpenChange}
        testId={`permission-row-app-${app.id}`}
        label={app.label}
        description={appDescription(app)}
        choice={choice ? STATE_LABEL[choice] : 'Mixed'}
        control={
          <PermissionStateSwitch
            value={choice}
            onChange={pick}
            busy={saving}
            aria-label={app.label}
          />
        }
        changed={scope.kind === 'agent' && own > 0}
        triggerRef={trigger}
        notes={
          <>
            {/* An account's description says it too, wherever that shows. */}
            {own > 0 ? (
              <span className={cn(app.id !== 'every' && (open ? 'hidden' : '@sm:hidden'))}>
                {rowsSet(own)}
              </span>
            ) : null}
            {fullAsksLess ? <span>{FULL_ASKS_LESS}</span> : null}
            {someAsk ? (
              <>
                <span>{APP_ROW_LEVEL['below-full-asks']}</span>
                <AppLink
                  disabled={saving}
                  aria-label={`Allow for them too: ${app.label}`}
                  onClick={() => {
                    // The link goes once the rows are set, so focus moves to the row first.
                    trigger.current?.focus();
                    pick('allowed');
                  }}
                >
                  Allow for them too
                </AppLink>
              </>
            ) : null}
          </>
        }
      >
        <ul aria-label={`${app.label} actions`}>
          {rows.map((row) => (
            <AppRowItem key={row.id} scope={scope} app={app} row={row} networkOpen={networkOpen} />
          ))}
        </ul>
        <p className="text-muted-foreground pt-2 text-xs">
          {TWO_ROWS} {TWO_ROWS_LIKE}
        </p>
      </RowShell>
      <AllowAppDialog step={step} app={app} who={who} networkOpen={networkOpen} pending={saving} />
    </>
  );
}
