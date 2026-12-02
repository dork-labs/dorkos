import { useState, type ReactNode } from 'react';
import type { Transport } from '@dorkos/shared/transport';
import { RuntimeSigninBanner } from '@/layers/widgets/app-banner';
import { TransportProvider, useTransport } from '@/layers/shared/model';
import { ClaudeAccountsSection, MainSignInCard } from '@/layers/features/settings';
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
          return Reflect.get(target, prop, receiver);
        },
      })
  );
  return <TransportProvider transport={transport}>{children}</TransportProvider>;
}

/** Real recovery components over mock account records; no login or account probe. */
export function AccountSigninShowcases() {
  return (
    <PlaygroundSection
      title="Account sign-in recovery"
      description="Mock accounts needing a sign-in, one with agents waiting on it."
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
          </div>
        </WaitingAgentsTransport>
      </MockedQueryProvider>
    </PlaygroundSection>
  );
}
