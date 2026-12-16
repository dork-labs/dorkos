/**
 * What the Advanced sharing tests share: made-up destinations, a transport whose view answers in
 * turn, a render through the real hooks, and a stand-in for the window's fetch holding a change
 * for "Confirm it's you".
 *
 * @module features/settings/__tests__/telemetry-destinations.fixtures
 */
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  TelemetryDestinationView,
  TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTelemetryDestination, createMockTransport } from '@dorkos/test-utils';
import { createQueryClientConfig } from '@/layers/shared/lib/query-client';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, requestActionStepUp } from '@/layers/shared/lib';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { AdvancedTelemetrySection } from '../ui/privacy/AdvancedTelemetrySection';

/** Radix and motion read browser APIs jsdom lacks. */
export function stubBrowser(): void {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as never;
}

/** A made-up key, to look for anywhere it must not be. */
export const SECRET = 'phc_made_up_secret_value';

/** A PostHog with its key, an OTLP collector on plain http, and one that is off. */
export const THREE: TelemetryDestinationView[] = [
  createMockTelemetryDestination({
    id: 'td_one00001',
    name: 'Team PostHog',
    format: 'posthog',
    address: 'https://eu.posthog.example',
    keySet: true,
  }),
  createMockTelemetryDestination({
    id: 'td_two00002',
    format: 'otlp',
    address: 'http://collector.example:4318',
    unencrypted: true,
    headerNames: ['Authorization'],
  }),
  createMockTelemetryDestination({
    id: 'td_three003',
    name: 'Staging',
    address: 'https://staging.example',
    enabled: false,
  }),
];

/**
 * A transport whose view answers in turn with each of `views`, then the last one for good.
 *
 * @param views - The views, in the order the section reads them.
 * @param over - The writes this test stubs.
 */
export function transportWith(
  views: TelemetrySinkView[],
  over: Partial<Transport> = {}
): Transport {
  const getTelemetrySinkView = vi.fn();
  for (const view of views.slice(0, -1)) getTelemetrySinkView.mockResolvedValueOnce(view);
  getTelemetrySinkView.mockResolvedValue(views.at(-1));
  return createMockTransport({ getTelemetrySinkView, ...over });
}

/**
 * Render through the app's real caches and hooks; only the transport is made up.
 *
 * @param transport - The made-up transport.
 * @param ui - What to render: the section, open, unless a test says otherwise.
 * @returns The query client, to read what the caches keep.
 */
export function renderIt(
  transport: Transport,
  ui: ReactElement = <AdvancedTelemetrySection defaultOpen />
): QueryClient {
  const client = new QueryClient({
    ...createQueryClientConfig(),
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <TooltipProvider>{ui}</TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return client;
}

/** One destination's row, once it shows. */
export const row = async (id: string) =>
  within(await screen.findByTestId(`telemetry-destination-${id}`));

/**
 * Everything the caches hold, as text: every change's input and every read's answer.
 *
 * @param client - The query client {@link renderIt} returned.
 */
export function cacheText(client: QueryClient): string {
  return JSON.stringify({
    mutations: client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables ?? null),
    queries: client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data ?? null),
  });
}

/**
 * A change the server holds, as the window's fetch answers it: it opens the sheet for
 * `heldActionId`, waits, and answers with the change's own result, or rejects as a cancel does.
 *
 * @param heldActionId - A made-up held action id; the test finishes it.
 */
export function heldChange<T>(heldActionId: string) {
  return vi.fn(async () => {
    const outcome = await requestActionStepUp(heldActionId);
    if (outcome.kind !== 'confirmed') {
      throw Object.assign(new Error(STEP_UP_NOT_CONFIRMED_MESSAGE), { code: 'step_up_required' });
    }
    return outcome.result as T;
  });
}
