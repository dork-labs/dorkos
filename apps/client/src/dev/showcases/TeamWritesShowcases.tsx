import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import type {
  ConnectorTeamWritesCheck,
  ConnectorTeamWritesState,
  ConnectorWritesBackRead,
} from '@dorkos/shared/connector-exclusion-schemas';
import type {
  ConnectorConnectionDetail,
  ConnectorConnectionSummary,
} from '@dorkos/shared/connector-resource-schemas';
import { TransportProvider } from '@/layers/shared/model';
import { AgentAllowanceBlock, NeedsYou, WritesBackBlock } from '@/layers/features/connections';
import { TrustedSourcesSection } from '@/layers/features/permissions';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

/*
 * Letting the agents you made update Linear without asking: the card under Needs you, and the
 * switch on the account's page beside its two neighbours. Answering works here, with no "Confirm
 * it's you" sheet. "Acme" is made up.
 */

const ID = 'conn-acme';

/** The account, with only the fields these screens read. */
const ACCOUNT = { connectionId: ID, toolkit: 'linear', label: 'Acme' };

/** The same account when nobody named it: its label is the app's id. */
const UNNAMED = { label: 'linear', identityHint: 'pat@acme.example' };

const DETAIL = {
  connection: { ...ACCOUNT, everyAgent: null, everyAgentLevel: null },
  agents: [{ agentId: 'agent-pip', displayName: 'Pip' }],
} as unknown as ConnectorConnectionDetail;

const TRUSTED_LINEAR = {
  id: 'ts_acme000001',
  kind: 'connection',
  connectionId: ID,
  toolkit: 'linear',
  addedAt: '2026-12-01T00:00:00.000Z',
};

const CHECK: ConnectorTeamWritesCheck = {
  linkedIssues: 8,
  linkedIssuesNeeded: 20,
  cleanTeams: 1,
  teams: 2,
  unanswered: 3,
  waitingFor: 'answers',
  synced: 0,
  syncedWith: [],
};

/** Runs one demo over a server that remembers what was answered. */
function LinearAccount({
  start,
  account = {},
  trustEnded = false,
  children,
}: {
  start: Partial<ConnectorTeamWritesState>;
  account?: Partial<typeof UNNAMED>;
  /** Whether agents have already changed Linear without asking. */
  trustEnded?: boolean;
  children: React.ReactNode;
}) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  const [transport] = useState<Transport>(() => {
    // A Proxy, not a spread: the playground transport is itself a Proxy.
    const base = createPlaygroundTransport();
    let team: ConnectorTeamWritesState = {
      connectionId: ID,
      teamWritesUnasked: false,
      teamWritesConfirmedAt: null,
      supported: true,
      ready: true,
      severalAccounts: false,
      check: null,
      checkUnreadable: false,
      ...start,
    };
    let waiting = true;
    const answers: Record<string, (...args: never[]) => Promise<unknown>> = {
      listTrustedSources: () =>
        Promise.resolve({
          trustedSources: [TRUSTED_LINEAR],
          trustEnded: trustEnded ? [TRUSTED_LINEAR.id] : [],
          nextCursor: null,
        }),
      getConnectorAgentRequests: () => Promise.resolve([]),
      getConnectorManagementReviews: () => Promise.resolve([]),
      getMiniAppAccess: () => Promise.resolve({ waiting: [], allowed: [] }),
      listConnectorAgentAllowances: () =>
        Promise.resolve({ connectionId: ID, allowances: [], nextCursor: null }),
      getConnectorConnections: () =>
        Promise.resolve({
          connections: [
            {
              ...ACCOUNT,
              ...account,
              ...(waiting && {
                teamWritesOffer: {
                  linkedIssues: 20,
                  teams: 2,
                },
              }),
            } as unknown as ConnectorConnectionSummary,
          ],
        }),
      getConnectorWritesBack: (): Promise<ConnectorWritesBackRead> =>
        Promise.resolve({
          connectionId: ID,
          writesBackUnasked: false,
          writesBackAttestedAt: null,
          supported: true,
          teamWrites: team,
        }),
      setConnectorTeamWrites: (_id: string, on: boolean) => {
        waiting = false;
        const change = {
          teamWritesUnasked: on,
          teamWritesConfirmedAt: on ? new Date().toISOString() : null,
        };
        team = { ...team, ...change };
        return Promise.resolve({
          connectionId: ID,
          ...change,
          supported: true,
          ready: team.ready,
          changed: true,
        });
      },
      dismissConnectorTeamWritesOffer: () => {
        waiting = false;
        return Promise.resolve({
          connectionId: ID,
          teamWritesDismissedAt: new Date().toISOString(),
          changed: true,
        });
      },
    };
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop in answers) return answers[prop];
        return Reflect.get(target, prop, receiver);
      },
    });
  });
  return (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
}

const ON = { teamWritesUnasked: true };
const SYNCED = { ...CHECK, synced: 1, syncedWith: ['jira'] };
const NO_READER: ConnectorTeamWritesCheck = { ...CHECK, waitingFor: 'agent-with-read' };
const NOT_USED: ConnectorTeamWritesCheck = { ...CHECK, waitingFor: 'agent-use' };

const SWITCHES: { label: string; start: Partial<ConnectorTeamWritesState> }[] = [
  { label: 'On, synced to another app', start: { ...ON, ready: false, check: SYNCED } },
  { label: 'On, still checking', start: { ...ON, ready: false, check: CHECK } },
  { label: 'On, no agent with Read', start: { ...ON, ready: false, check: NO_READER } },
  { label: 'On, not used yet', start: { ...ON, ready: false, check: NOT_USED } },
  { label: 'On, couldn’t check', start: { ...ON, ready: false, checkUnreadable: true } },
  { label: 'More than one account', start: { severalAccounts: true } },
  { label: 'Still checking', start: { ready: false, check: CHECK } },
  { label: 'No agent with Read', start: { ready: false, check: NO_READER } },
  { label: 'Not used yet', start: { ready: false, check: NOT_USED } },
  { label: 'Couldn’t check', start: { ready: false, checkUnreadable: true } },
  { label: 'Synced to another app', start: { ready: false, check: SYNCED } },
];

const OFFERS: { label: string; account?: Partial<typeof UNNAMED> }[] = [
  { label: 'Under Needs you' },
  { label: 'Under Needs you, an account nobody named', account: UNNAMED },
];

const noop = () => {};

/** The team-writes card and switch, in every state. */
export function TeamWritesShowcases() {
  return (
    <PlaygroundSection
      title="Update Linear without asking"
      description="Lets agents you made create and edit Linear issues with no card. The offer comes by itself under Needs you; the switch stays on the account's page. Off is immediate."
    >
      {OFFERS.map(({ label, account }) => (
        <div key={label}>
          <ShowcaseLabel>{label}</ShowcaseLabel>
          <ShowcaseDemo responsive>
            <LinearAccount start={{}} account={account}>
              <NeedsYou services={new Map()} onOpenRequest={noop} onOpenReview={noop} />
            </LinearAccount>
          </ShowcaseDemo>
        </div>
      ))}
      {[false, true].map((teamWritesUnasked) => (
        <div key={String(teamWritesUnasked)}>
          <ShowcaseLabel>
            {teamWritesUnasked
              ? 'The three Linear controls together, on'
              : 'The three Linear controls together'}
          </ShowcaseLabel>
          <ShowcaseDemo responsive>
            <LinearAccount start={{ teamWritesUnasked }}>
              <div className="space-y-7">
                <WritesBackBlock
                  connectionId={ID}
                  appName="Linear"
                  accountLabel="Acme"
                  accountName="Acme · pat@acme.example"
                />
                <AgentAllowanceBlock detail={DETAIL} appName="Linear" />
              </div>
            </LinearAccount>
          </ShowcaseDemo>
        </div>
      ))}
      {SWITCHES.map(({ label, start }) => (
        <div key={label}>
          <ShowcaseLabel>{label}</ShowcaseLabel>
          <ShowcaseDemo responsive>
            <LinearAccount start={start}>
              <WritesBackBlock
                connectionId={ID}
                appName="Linear"
                accountLabel="Acme"
                accountName="Acme · pat@acme.example"
              />
            </LinearAccount>
          </ShowcaseDemo>
        </div>
      ))}
      {[false, true].map((trustEnded) => (
        <div key={String(trustEnded)}>
          <ShowcaseLabel>
            {trustEnded
              ? 'Linear in Trusted sources, once agents updated it without asking'
              : 'Linear in Trusted sources'}
          </ShowcaseLabel>
          <ShowcaseDemo responsive>
            <LinearAccount start={{}} trustEnded={trustEnded}>
              <TrustedSourcesSection />
            </LinearAccount>
          </ShowcaseDemo>
        </div>
      ))}
    </PlaygroundSection>
  );
}
