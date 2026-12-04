import { CircleAlert, Trash2 } from 'lucide-react';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { ServerConfig } from '@dorkos/shared/types';
import { accountWindow, cn, shortenHomePath } from '@/layers/shared/lib';
import { useIsMobile } from '@/layers/shared/model';
import { Button, buttonVariants, UsageBar } from '@/layers/shared/ui';
import {
  AccountSigninIdentity,
  SignInAgain,
  useAccountRowState,
  useSameLoginAs,
} from '@/layers/entities/runtime';
import { AccountSignedOutLine } from './AccountSignedOut';
import { AccountColorControl } from './AccountColorControl';
import { AccountRowRules, type AccountRule } from './AccountRowRules';

type Account = NonNullable<ServerConfig['claudeCode']>['accounts'][number];

/**
 * One account: what it is called, where it lives, and whether DorkOS can read
 * it. A registered account can be removed; this computer's own sign-in (Main,
 * passed without `onRemove`) cannot. Signed out, it says who waits on it and
 * puts "Sign in again" where its usage bars stand (DOR-3115). A second folder
 * on the same Claude login says so and leaves the bars to the first: they
 * share one plan.
 */
export function ClaudeAccountRow({
  name,
  account,
  isActive,
  onRemove,
  onChooseColor,
  rule,
  disabled,
  identity,
  signInState,
}: {
  name: string;
  signInState?: AccountUsage['signInState'];
  account: Pick<Account, 'path' | 'color' | 'colorIsDefault' | 'isAccountRoot'>;
  isActive: boolean;
  /** Removes the account from the registry; absent for an account that is not in it. */
  onRemove?: () => void;
  onChooseColor: (color: string | null) => void;
  /**
   * The account's rules (spec `flow-multiproject` §8.5, Re-seat P0): its id,
   * the projects it is kept to, and its automatic moves. Absent for a row
   * nothing can name.
   */
  rule?: AccountRule | null;
  disabled: boolean;
  /** The account's identity and usage, present only while the identity gate is open. */
  identity: { usage: AccountUsage | undefined } | null;
}) {
  const rowState = useAccountRowState(rule?.accountId, signInState).kind;
  const signedOut = rowState === 'signed-out';
  // A row with its own sign-in news says that instead.
  const sameLoginAs = useSameLoginAs(rowState === 'healthy' ? rule?.accountId : undefined);
  // On a phone the button goes under the status line, so the name keeps its width.
  const signInBeside = !useIsMobile();
  const signIn = <SignInAgain accountRoot={account.path} name={name} />;
  return (
    <div className="flex items-start gap-3" data-testid="claude-account-row">
      {identity && (
        <span className="mt-1 flex">
          <AccountColorControl
            name={name}
            color={account.color}
            colorIsDefault={account.colorIsDefault}
            onChoose={onChooseColor}
            disabled={disabled}
          />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {name}
          {isActive && <span className="text-muted-foreground ml-2 text-xs">in use</span>}
        </p>
        <p className="text-muted-foreground truncate font-mono text-xs" title={account.path}>
          {shortenHomePath(account.path)}
        </p>
        {signedOut ? (
          <>
            <AccountSignedOutLine accountId={rule?.accountId} name={name} />
            {!signInBeside && <div className="mt-2">{signIn}</div>}
          </>
        ) : (
          <AccountSigninIdentity
            accountId={rule?.accountId}
            accountRoot={account.path}
            name={name}
            signInState={signInState}
          />
        )}
        {sameLoginAs && (
          <p className="text-muted-foreground mt-1 text-xs" data-testid="claude-account-same-login">
            Same account as {sameLoginAs} · one plan
          </p>
        )}
        {rule && <AccountRowRules name={name} rule={rule} disabled={disabled} />}
        {!account.isAccountRoot && (
          <p
            className="text-muted-foreground mt-1 flex items-start gap-1.5 text-xs"
            data-testid="claude-account-not-ready"
          >
            <CircleAlert className="text-destructive mt-px size-3 shrink-0" aria-hidden />
            <span>Not a Claude Code account yet. No chats show from it.</span>
          </p>
        )}
      </div>
      {signedOut
        ? signInBeside && <div className="w-36 shrink-0 pt-0.5">{signIn}</div>
        : identity &&
          (sameLoginAs ? (
            // The bars belong to the login, and the first row shows them. The
            // empty column keeps rows lined up; a phone gives the width to the name.
            signInBeside && <div className="w-36 shrink-0" aria-hidden="true" />
          ) : (
            <div className="w-36 shrink-0 space-y-1 pt-0.5">
              <UsageBar window={accountWindow(identity.usage, 'five_hour')} label="5h" compact />
              <UsageBar window={accountWindow(identity.usage, 'seven_day')} label="wk" compact />
            </div>
          ))}
      {onRemove ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={onRemove}
          disabled={disabled}
          aria-label={`Remove ${name}`}
        >
          <Trash2 className="size-3.5" />
        </Button>
      ) : (
        // Holds the remove button's place so every row's bars line up. It wears
        // the button's own classes, so its width follows the button's. Not a
        // button and not focusable: nothing to click, nothing to announce.
        <span
          aria-hidden="true"
          data-testid="claude-account-remove-spacer"
          className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'invisible')}
        >
          <Trash2 className="size-3.5" />
        </span>
      )}
    </div>
  );
}
