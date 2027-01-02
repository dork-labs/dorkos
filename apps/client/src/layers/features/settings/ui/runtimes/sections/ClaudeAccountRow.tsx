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
import { OnlyForLine } from './AccountProjectRules';
import { AccountRowRules, type AccountRule } from './AccountRowRules';

type Account = NonNullable<ServerConfig['claudeCode']>['accounts'][number];

/**
 * One account: what it is called, where it lives, and whether DorkOS can read
 * it. A registered account can be removed; this computer's own sign-in (Main,
 * passed without `onRemove`) cannot. Signed out, it says who waits on it and
 * puts "Sign in again" where its usage bars stand (DOR-3115). A second folder
 * on the same Claude login says so and leaves the bars to the first: they
 * share one plan.
 *
 * On a phone the parts stack, each at the name's full width: who it is, its
 * usage, then its rules. Beside the bars they wrapped to a word a line.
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
  const isMobile = useIsMobile();
  const signIn = <SignInAgain accountRoot={account.path} name={name} />;
  const nameLine = (
    <p className="text-sm font-medium break-words">
      {name}
      {isActive && (
        // A real space, so a screen reader doesn't run the two together.
        <>
          {' '}
          <span className="text-muted-foreground ml-1 text-xs whitespace-nowrap">in use</span>
        </>
      )}
    </p>
  );
  const about = (
    <>
      <p className="text-muted-foreground truncate font-mono text-xs" title={account.path}>
        {shortenHomePath(account.path)}
      </p>
      {signedOut ? (
        <>
          <AccountSignedOutLine
            accountId={rule?.accountId}
            accountRoot={account.path}
            name={name}
          />
          {isMobile && <div className="mt-2">{signIn}</div>}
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
      {rule && <OnlyForLine onlyProjects={rule.onlyProjects} />}
    </>
  );
  const rules = rule && <AccountRowRules name={name} rule={rule} disabled={disabled} />;
  const notReady = !account.isAccountRoot && (
    <p
      className="text-muted-foreground mt-1 flex items-start gap-1.5 text-xs"
      data-testid="claude-account-not-ready"
    >
      <CircleAlert className="text-destructive mt-px size-3 shrink-0" aria-hidden />
      <span>Not a Claude Code account yet. No chats show from it.</span>
    </p>
  );
  // Compact keeps the numbers in a tooltip, which a phone can't open, so there they are drawn.
  const bars = identity && !signedOut && !sameLoginAs && (
    <>
      <UsageBar
        window={accountWindow(identity.usage, 'five_hour')}
        label={isMobile ? '5-hour' : '5h'}
        compact={!isMobile}
      />
      <UsageBar
        window={accountWindow(identity.usage, 'seven_day')}
        label={isMobile ? 'Weekly' : 'wk'}
        compact={!isMobile}
      />
    </>
  );
  const colorDot = identity && (
    <span className="mt-1 flex max-md:mt-2">
      <AccountColorControl
        name={name}
        color={account.color}
        colorIsDefault={account.colorIsDefault}
        onChoose={onChooseColor}
        disabled={disabled}
      />
    </span>
  );
  const removeButton = onRemove && (
    <Button
      variant="ghost"
      size="sm"
      onClick={onRemove}
      disabled={disabled}
      aria-label={`Remove ${name}`}
      // Centred on the name's line without making that line taller.
      className="max-md:-my-2.5 max-md:-mr-3 max-md:min-w-11"
    >
      <Trash2 className="size-(--size-icon-sm) md:size-3.5" />
    </Button>
  );

  // One tree for both layouts, so turning a phone sideways never remounts the
  // rules and drops a dialog someone is filling in.
  return (
    // The padding keeps accounts further apart than the parts inside one.
    <div className="flex items-start gap-3 max-md:pt-4" data-testid="claude-account-row">
      {colorDot}
      <div className="min-w-0 flex-1 max-md:space-y-3">
        <div>
          {isMobile ? (
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">{nameLine}</div>
              {removeButton}
            </div>
          ) : (
            nameLine
          )}
          {about}
          {notReady}
        </div>
        {isMobile && bars && <div className="space-y-2">{bars}</div>}
        {rules && <div>{rules}</div>}
      </div>
      {!isMobile &&
        (signedOut ? (
          <div className="w-36 shrink-0 pt-0.5">{signIn}</div>
        ) : (
          // The bars belong to the login, and its first row shows them. A second
          // row keeps the empty column, so rows line up.
          identity && <div className="w-36 shrink-0 space-y-1 pt-0.5">{bars}</div>
        ))}
      {!isMobile &&
        (removeButton ?? (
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
        ))}
    </div>
  );
}
