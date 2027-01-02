import { useState, type ReactNode } from 'react';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { RuntimeSigninBanner, useSigninRecoveryToast } from '@/layers/widgets/app-banner';
import { TransportProvider, useTransport } from '@/layers/shared/model';
import { InboxRow } from '@/layers/features/inbox';
import { LoginConnect } from '@/layers/features/runtime-connect';
import { ClaudeAccountsSection, MainSignInCard } from '@/layers/features/settings';
import { Button } from '@/layers/shared/ui';
import { MockedQueryProvider } from './settings-showcase-helpers';
import { MOCK_SERVER_CONFIG_MULTI_ACCOUNT } from './settings-mock-data';
import { MOCK_ACCOUNT_USAGE } from './account-mock-data';
import { PlaygroundSection } from '../PlaygroundSection';

const accounts = MOCK_SERVER_CONFIG_MULTI_ACCOUNT.claudeCode!.accounts.slice(0, 2).map(
  (account, index) => ({
    ...account,
    id: `claude${5 - index}`,
    label: `Claude${5 - index}`,
    path: `/Users/dev/.claude${5 - index}`,
    onlyProjects: undefined,
  })
);
const config = {
  ...MOCK_SERVER_CONFIG_MULTI_ACCOUNT,
  agentsUseMainSignIn: false,
  claudeCode: {
    ...MOCK_SERVER_CONFIG_MULTI_ACCOUNT.claudeCode!,
    accounts,
    resolvedAccount: accounts[0].path,
    resolvedAccountId: accounts[0].id,
    projectAccounts: [],
  },
};
const usage = accounts.map((account) => ({
  ...MOCK_ACCOUNT_USAGE[0],
  accountId: account.id,
  path: account.path,
  label: account.label,
  color: account.color,
  signInState: 'signed-out' as const,
}));

/** Made-up agents waiting on the first account; the second has none waiting. */
const WAITING_AGENTS = [
  { id: 'agent-scribe', name: 'scribe' },
  { id: 'agent-ledger', name: 'ledger' },
  { id: 'agent-courier', name: 'courier' },
  { id: 'agent-almanac', name: 'almanac' },
];

/** The ambient transport, answering who waits on each account from the fixtures above. */
function WaitingAgentsTransport({ children }: { children: ReactNode }) {
  const outer = useTransport();
  const [transport] = useState<Transport>(
    () =>
      new Proxy(outer, {
        get(target, prop, receiver) {
          if (prop === 'getAccountWaits') {
            return async () => ({
              accounts: [
                { accountId: accounts[0].id, agentIds: WAITING_AGENTS.map((agent) => agent.id) },
              ],
            });
          }
          if (prop === 'listMeshAgents') return async () => ({ agents: WAITING_AGENTS });
          // A refetch keeps these accounts, so names stay put after a resize.
          if (prop === 'getConfig') return async () => config;
          return Reflect.get(target, prop, receiver);
        },
      })
  );
  return <TransportProvider transport={transport}>{children}</TransportProvider>;
}

/**
 * The real recovery toast: Claude5 starts signed out with four agents waiting,
 * and the button plays the sign-in coming back (or going out again).
 */
function RecoveryToastDemo() {
  const subject = `claude-code:${accounts[0].path}`;
  const [signedOut, setSignedOut] = useState(true);
  useSigninRecoveryToast(signedOut ? [subject] : []);
  return (
    <Button variant="secondary" size="sm" onClick={() => setSignedOut((out) => !out)}>
      {signedOut ? 'Play Claude5 signing in again' : 'Sign Claude5 out again'}
    </Button>
  );
}

/** Made-up accounts all signed in; Work and Spare hold the same Claude login. */
const SAME_LOGIN_NAMES = ['Work', 'Spare', 'Personal'];
const sameLoginAccounts = MOCK_SERVER_CONFIG_MULTI_ACCOUNT.claudeCode!.accounts.slice(0, 3).map(
  (account, index) => ({
    ...account,
    id: SAME_LOGIN_NAMES[index].toLowerCase(),
    label: SAME_LOGIN_NAMES[index],
    path: `/Users/dev/.claude-${SAME_LOGIN_NAMES[index].toLowerCase()}`,
    isAccountRoot: true,
    onlyProjects: undefined,
  })
);
const sameLoginConfig = {
  ...config,
  claudeCode: {
    ...config.claudeCode,
    accounts: sameLoginAccounts,
    resolvedAccount: sameLoginAccounts[0].path,
    resolvedAccountId: sameLoginAccounts[0].id,
  },
};
const sameLoginUsage = sameLoginAccounts.map((account) => ({
  ...MOCK_ACCOUNT_USAGE[0],
  accountId: account.id,
  path: account.path,
  label: account.label,
  color: account.color,
  signInState: 'signed-in' as const,
}));

/** The ambient transport, answering the sign-in list with Work and Spare on one login. */
function SameLoginTransport({ children }: { children: ReactNode }) {
  const outer = useTransport();
  const [transport] = useState<Transport>(
    () =>
      new Proxy(outer, {
        get(target, prop, receiver) {
          if (prop === 'getConfig') return async () => sameLoginConfig;
          if (prop === 'getClaudeSigninPolicy') {
            return async () => ({
              deniedOrganizations: [],
              folders: [],
              accounts: sameLoginAccounts.map((account) => ({
                accountId: account.id,
                path: account.path,
                name: account.label,
                identity: { state: 'confirmed' },
                login: account.id === 'personal' ? 'demo-login-b' : 'demo-login-a',
              })),
            });
          }
          return Reflect.get(target, prop, receiver);
        },
      })
  );
  return <TransportProvider transport={transport}>{children}</TransportProvider>;
}

/** The ambient transport with a Claude API key saved, and Claude on DorkOS credits if asked. */
function SavedKeyTransport({
  onCredits = false,
  children,
}: {
  onCredits?: boolean;
  children: ReactNode;
}) {
  const outer = useTransport();
  const [transport] = useState<Transport>(
    () =>
      new Proxy(outer, {
        get(target, prop, receiver) {
          if (prop === 'getRuntimeKeyStatus') {
            return async () => ({ key: { saved: true, last4: 'demo' } });
          }
          if (prop === 'getCloudCredits' && onCredits) {
            return async () => ({
              enabled: true,
              killed: false,
              runtimes: { 'claude-code': 'wired' },
              defaults: { 'claude-code': { runsOn: 'credits', chosenBy: 'user' } },
              notices: [],
            });
          }
          return Reflect.get(target, prop, receiver);
        },
      })
  );
  return <TransportProvider transport={transport}>{children}</TransportProvider>;
}

/** The Inbox row a saved key writes when it ends a sign-in warning. */
const ENDED_BY_KEY: NotificationDTO = {
  id: '01JZB0000000000000000090',
  kind: 'signin.required',
  tier: 'blocking',
  subject: { type: 'system', id: `claude-code:${accounts[0].path}` },
  title: 'Claude chats now use your API key, billed per use.',
  createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  readAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  resolvedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  outcome: 'cleared',
  clearedBy: 'key',
};

/** The same row where some chats can be on DorkOS credits. */
const ENDED_BY_KEY_EXCEPT_CREDITS: NotificationDTO = {
  ...ENDED_BY_KEY,
  id: '01JZB0000000000000000091',
  title: 'Claude chats now use your API key, billed per use, except chats on credits.',
};

/** Real recovery components over mock account records; no login or account probe. */
export function AccountSigninShowcases() {
  return (
    <PlaygroundSection
      title="Account sign-in recovery"
      description="Mock accounts needing a sign-in, one with agents waiting on it, the toast when it is back, two folders on one login, and what changes once an API key is saved."
    >
      <MockedQueryProvider config={config} usage={usage}>
        <WaitingAgentsTransport>
          <div className="w-full space-y-6">
            <div data-testid="signin-shot-one">
              <RuntimeSigninBanner runtimes={[`claude-code:${accounts[0].path}`]} />
            </div>
            <div data-testid="signin-shot-two">
              <RuntimeSigninBanner
                runtimes={accounts.map((account) => `claude-code:${account.path}`)}
              />
            </div>
            <div data-testid="signin-shot-rows" className="rounded-lg border p-4">
              <ClaudeAccountsSection />
            </div>
            <div data-testid="signin-shot-main-switch">
              <MainSignInCard />
            </div>
            <div data-testid="signin-shot-toast">
              <RecoveryToastDemo />
            </div>
          </div>
        </WaitingAgentsTransport>
      </MockedQueryProvider>
      <MockedQueryProvider config={sameLoginConfig} usage={sameLoginUsage}>
        <SameLoginTransport>
          <div data-testid="signin-shot-same-login" className="mt-6 w-full rounded-lg border p-4">
            <ClaudeAccountsSection />
          </div>
        </SameLoginTransport>
      </MockedQueryProvider>
      <MockedQueryProvider config={config} usage={usage}>
        <WaitingAgentsTransport>
          <SavedKeyTransport>
            <div className="mt-6 w-full space-y-6">
              <div data-testid="signin-shot-key-rows" className="rounded-lg border p-4">
                <ClaudeAccountsSection />
              </div>
              <div data-testid="signin-shot-key-inbox" className="rounded-lg border p-2">
                <InboxRow notification={ENDED_BY_KEY} agent={undefined} onOpen={() => {}} />
              </div>
              <div data-testid="signin-shot-key-inbox-credits" className="rounded-lg border p-2">
                <InboxRow
                  notification={ENDED_BY_KEY_EXCEPT_CREDITS}
                  agent={undefined}
                  onOpen={() => {}}
                />
              </div>
              <div data-testid="signin-shot-key-form" className="rounded-lg border p-4">
                <LoginConnect type="claude-code" />
              </div>
            </div>
          </SavedKeyTransport>
        </WaitingAgentsTransport>
      </MockedQueryProvider>
      <MockedQueryProvider config={config} usage={usage}>
        <SavedKeyTransport onCredits>
          <div
            data-testid="signin-shot-key-form-credits"
            className="mt-6 w-full rounded-lg border p-4"
          >
            <LoginConnect type="claude-code" />
          </div>
        </SavedKeyTransport>
      </MockedQueryProvider>
    </PlaygroundSection>
  );
}
