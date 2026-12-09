import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Transport } from '@dorkos/shared/transport';
import type { ConnectorConnectionDetail } from '@dorkos/shared/connector-resource-schemas';
import type {
  ConnectorAgentAllowance,
  ConnectorAgentAllowanceRequest,
} from '@dorkos/shared/connector-agent-allowance-schemas';
import { TransportProvider } from '@/layers/shared/model';
import { AgentAllowanceBlock } from '@/layers/features/connections';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

/*
 * "Issues without asking" on a Linear account's panel (DOR-5645): none yet, two agents, and a
 * load error. Adding and stopping work here, with no "Confirm it's you" sheet. Every name and
 * team id is made up.
 */

/** Only the fields the block reads; the rest of a real detail doesn't matter here. */
const DETAIL = {
  connection: {
    connectionId: 'conn-otter',
    toolkit: 'linear',
    everyAgent: null,
    everyAgentLevel: null,
  },
  agents: [
    { agentId: 'agent-pip', displayName: 'Pip' },
    { agentId: 'agent-juniper', displayName: 'Juniper' },
    { agentId: 'agent-moss', displayName: 'Moss' },
  ],
} as unknown as ConnectorConnectionDetail;

/** Made-up Linear teams every agent here can see. */
const TEAMS = [
  { id: '0a1b2c3d-0000-4000-8000-00000000000a', name: 'Aurora', key: 'AUR' },
  { id: '0a1b2c3d-0000-4000-8000-00000000000b', name: 'Borealis', key: 'BOR' },
  { id: '0a1b2c3d-0000-4000-8000-00000000000c', name: 'Cirrus', key: 'CIR' },
];

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

/** A transport whose list starts at `start`, or fails to load when it is an Error. */
function Allowances({ start }: { start: ConnectorAgentAllowance[] | Error }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  const [transport] = useState<Transport>(() => {
    // A Proxy, not a spread: the playground transport is itself a Proxy.
    const base = createPlaygroundTransport();
    let rows = start;
    const answers: Record<string, (...args: never[]) => Promise<unknown>> = {
      listConnectorAgentAllowances: (connectionId: string) =>
        rows instanceof Error
          ? Promise.reject(rows)
          : Promise.resolve({ connectionId, allowances: rows, nextCursor: null }),
      listConnectorAllowanceTeams: (connectionId: string, agentId: string) =>
        Promise.resolve({ connectionId, agentId, available: true, teams: TEAMS, nextCursor: null }),
      allowConnectorAgentWrites: (
        connectionId: string,
        agentId: string,
        request: ConnectorAgentAllowanceRequest
      ) => {
        const name = DETAIL.agents.find((agent) => agent.agentId === agentId)?.displayName ?? null;
        const row = {
          agentId,
          displayName: name,
          scope: request.scope,
          teams: request.teams,
          createdAt: new Date().toISOString(),
        };
        rows = [row, ...(rows instanceof Error ? [] : rows)];
        return Promise.resolve({ connectionId, ...row, allowed: true, changed: true });
      },
      stopConnectorAgentAllowance: (connectionId: string, agentId: string) => {
        if (!(rows instanceof Error)) rows = rows.filter((row) => row.agentId !== agentId);
        return Promise.resolve({
          connectionId,
          agentId,
          scope: 'linear-issues',
          teams: [],
          allowed: false,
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
      <TransportProvider transport={transport}>
        <AgentAllowanceBlock detail={DETAIL} appName="Linear" />
      </TransportProvider>
    </QueryClientProvider>
  );
}

const STATES: { label: string; start: () => ConnectorAgentAllowance[] | Error }[] = [
  { label: 'None yet (the default)', start: () => [] },
  {
    label: 'Two agents',
    start: () => [
      {
        agentId: 'agent-pip',
        displayName: 'Pip',
        scope: 'linear-issues',
        teams: [TEAMS[0]!.id],
        createdAt: hoursAgo(3),
      },
      {
        agentId: 'agent-juniper',
        displayName: 'Juniper',
        scope: 'linear-issues',
        teams: [TEAMS[0]!.id, TEAMS[1]!.id],
        createdAt: hoursAgo(50),
      },
    ],
  },
  { label: 'Load error', start: () => new Error('down') },
];

/** The "Issues without asking" row's states. */
export function AgentAllowanceShowcases() {
  return (
    <PlaygroundSection
      title="Issues without asking"
      description="A Linear account's panel: the agents that create, edit and archive issues in chosen teams with no card. Adding asks for a confirm; Stop is immediate."
    >
      <ShowcaseDemo responsive>
        <div className="space-y-6">
          {STATES.map((state) => (
            <div key={state.label} className="space-y-2">
              <ShowcaseLabel>{state.label}</ShowcaseLabel>
              <Allowances start={state.start()} />
            </div>
          ))}
        </div>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
