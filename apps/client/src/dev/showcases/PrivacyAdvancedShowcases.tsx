/**
 * Privacy & Data → Advanced (DOR-5000), drawn without a server: each state is the real section
 * over a playground transport that answers with a made-up sink view. Send test event answers
 * "arrived" on the first destination and a 503 on the others; every change runs in memory.
 *
 * @module dev/showcases/PrivacyAdvancedShowcases
 */
import { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationFormat,
  TelemetryDestinationTestResult,
  TelemetryDestinationUpdateInput,
  TelemetryDestinationView,
  TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import type { Transport } from '@dorkos/shared/transport';
import {
  AddDestinationForm,
  AdvancedTelemetrySection,
  PrivacyTab,
} from '@/layers/features/settings';
import { TransportProvider } from '@/layers/shared/model';
import { createPlaygroundTransport } from '../playground-transport';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseDemo } from '../ShowcaseDemo';
import { ShowcaseLabel } from '../ShowcaseLabel';

/** Three made-up destinations: a PostHog with its key, an OTLP collector on plain http, one off. */
const THREE: TelemetryDestinationView[] = [
  {
    id: 'td_demo0001',
    name: 'Team PostHog',
    enabled: true,
    format: 'posthog',
    address: 'https://eu.i.posthog.example',
    keySet: true,
    unencrypted: false,
  },
  {
    id: 'td_demo0002',
    name: null,
    enabled: true,
    format: 'otlp',
    address: 'http://collector.office.example:4318',
    headerNames: ['Authorization'],
    unencrypted: true,
  },
  {
    id: 'td_demo0003',
    name: 'Staging ingest',
    enabled: false,
    format: 'dorkos',
    address: 'https://staging-ingest.example',
    unencrypted: false,
  },
];

/** A view with nothing set by the environment, overridden field by field. */
function view(over: Partial<TelemetrySinkView> = {}): TelemetrySinkView {
  return {
    builtIn: { value: 'dorkos', source: 'config' },
    defaultOverride: false,
    killSwitch: false,
    envPosthog: null,
    destinations: [],
    ...over,
  };
}

/** The address an add carries, whichever field its format uses. */
function addressOf(input: TelemetryDestinationAddInput): string {
  return input.url ?? input.host ?? input.endpoint ?? '';
}

/** The playground transport, answering the destination doors in memory. */
function sinkTransport(start: TelemetrySinkView): Transport {
  let state: TelemetrySinkView = { ...start, destinations: [...start.destinations] };
  return new Proxy(createPlaygroundTransport(), {
    get: (target, prop, receiver) => {
      if (prop === 'getTelemetrySinkView') return async () => state;
      if (prop === 'testTelemetryDestination') {
        return async (id: string): Promise<TelemetryDestinationTestResult> =>
          id === state.destinations[0]?.id
            ? { ok: true, status: 200, latencyMs: 142 }
            : { ok: false, status: 503, latencyMs: 88, reason: 'http-status' };
      }
      if (prop === 'addTelemetryDestination') {
        return async (input: TelemetryDestinationAddInput) => {
          const added: TelemetryDestinationView = {
            id: `td_demo${String(state.destinations.length + 10).padStart(4, '0')}`,
            name: input.name ?? null,
            enabled: true,
            format: input.format,
            address: addressOf(input),
            ...(input.format === 'posthog' ? { keySet: true } : {}),
            ...(input.headers ? { headerNames: input.headers.map((h) => h.name) } : {}),
            unencrypted: addressOf(input).startsWith('http://'),
          };
          state = { ...state, destinations: [...state.destinations, added] };
          return added;
        };
      }
      if (prop === 'updateTelemetryDestination') {
        return async ({ id, name, enabled }: TelemetryDestinationUpdateInput) => {
          state = {
            ...state,
            destinations: state.destinations.map((d) =>
              d.id === id ? { ...d, ...(name ? { name } : {}), enabled: enabled ?? d.enabled } : d
            ),
          };
          return state.destinations.find((d) => d.id === id);
        };
      }
      if (prop === 'removeTelemetryDestination') {
        return async (id: string) => {
          state = { ...state, destinations: state.destinations.filter((d) => d.id !== id) };
        };
      }
      if (prop === 'setTelemetryBuiltInDestination') {
        return async (on: boolean) => {
          state = { ...state, builtIn: { value: on ? 'dorkos' : 'none', source: 'config' } };
          return state;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** One state: its own cache and transport, so states never share a list. */
function Demo({
  testId,
  start,
  children,
}: {
  testId: string;
  start: TelemetrySinkView;
  children: React.ReactNode;
}) {
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    []
  );
  const transport = useMemo(() => sinkTransport(start), [start]);
  return (
    <ShowcaseDemo responsive>
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <div data-testid={testId} className="w-[min(36rem,100%)]">
            {children}
          </div>
        </TransportProvider>
      </QueryClientProvider>
    </ShowcaseDemo>
  );
}

const EMPTY = view();
const WITH_THREE = view({ destinations: THREE });
const ENV_LOCKED = view({
  builtIn: { value: 'posthog', source: 'env', envVar: 'DORKOS_TELEMETRY_SINK' },
  envPosthog: { host: 'posthog.office.example', keySet: true },
  destinations: THREE.slice(0, 1),
});
const KILL_SWITCH = view({ killSwitch: true, destinations: THREE });
const LONG = view({
  destinations: [
    {
      id: 'td_demo0004',
      name: 'Product analytics for the whole growth and onboarding team',
      enabled: true,
      format: 'otlp',
      address: 'https://telemetry-ingest.a-very-long-subdomain-for-the-office.example/v1',
      headerNames: ['Authorization', 'X-Made-Up-Tenant-Identifier-Header'],
      unencrypted: false,
    },
    {
      id: 'td_demo0005',
      name: null,
      enabled: false,
      format: 'posthog',
      address: 'http://posthog.internal-analytics-cluster.office-network.example',
      keySet: false,
      unencrypted: true,
    },
  ],
});
const FORMATS: { format: TelemetryDestinationFormat; label: string }[] = [
  { format: 'dorkos', label: 'DorkOS: one address' },
  { format: 'posthog', label: 'PostHog: host and project key' },
  { format: 'otlp', label: 'OTLP: endpoint and headers' },
];

/** The Advanced section's states, and the add form in each format. */
export function PrivacyAdvancedShowcases() {
  return (
    <>
      <PlaygroundSection
        title="Privacy & Data: Advanced"
        description="Where the usage data a person shares goes: dorkos.ai and up to five of the owner's own. Press Send test event: the first row arrives, the others answer 503."
      >
        <ShowcaseLabel>Empty: dorkos.ai only</ShowcaseLabel>
        <Demo testId="privacy-advanced-empty" start={EMPTY}>
          <AdvancedTelemetrySection defaultOpen />
        </Demo>
        <ShowcaseLabel>Three destinations: one on plain http, one off</ShowcaseLabel>
        <Demo testId="privacy-advanced-three" start={WITH_THREE}>
          <AdvancedTelemetrySection defaultOpen />
        </Demo>
        <ShowcaseLabel>Long names and addresses wrap, never cut: try the 375px view</ShowcaseLabel>
        <Demo testId="privacy-advanced-long" start={LONG}>
          <AdvancedTelemetrySection defaultOpen />
        </Demo>
        <ShowcaseLabel>Set on this computer: DORKOS_TELEMETRY_SINK=posthog</ShowcaseLabel>
        <Demo testId="privacy-advanced-env-locked" start={ENV_LOCKED}>
          <AdvancedTelemetrySection defaultOpen />
        </Demo>
        <ShowcaseLabel>
          Kill switch on: one line at the top, every switch off and locked
        </ShowcaseLabel>
        <Demo testId="privacy-advanced-kill-switch" start={KILL_SWITCH}>
          <PrivacyTab />
        </Demo>
        <ShowcaseLabel>The whole tab: crash reports no longer name dorkos.ai</ShowcaseLabel>
        <Demo testId="privacy-advanced-whole-tab" start={WITH_THREE}>
          <PrivacyTab />
        </Demo>
      </PlaygroundSection>
      <PlaygroundSection
        title="Privacy & Data: add a destination"
        description="The add form in each format. Keys and header values are typed once and never shown again; plain http off this computer gets a warning."
      >
        {FORMATS.map(({ format, label }) => (
          <div key={format}>
            <ShowcaseLabel>{label}</ShowcaseLabel>
            <Demo testId={`privacy-add-${format}`} start={EMPTY}>
              <AddDestinationForm initialFormat={format} focusOnOpen={false} onClose={() => {}} />
            </Demo>
          </div>
        ))}
      </PlaygroundSection>
    </>
  );
}
