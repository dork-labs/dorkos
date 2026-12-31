/**
 * Fixtures for the permissions list tests: areas, actions, and the list over a mock transport.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type {
  PermissionActionEntry,
  PermissionAreaEntry,
  PermissionState,
  PermissionsResponse,
} from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';

import { PermissionList } from '../ui/PermissionList';

export type AreaId = PermissionAreaEntry['id'];

/** One action, following its area unless told otherwise. */
export function action(
  area: AreaId,
  id: string,
  title: string,
  state: PermissionState = 'allowed',
  extra: Partial<PermissionActionEntry> = {}
): PermissionActionEntry {
  return {
    id,
    title,
    tier: 'act',
    resolved: { area, state, source: 'preset', layer: 'default' },
    ...extra,
  };
}

/** One area at the default layer. */
export function area(
  id: AreaId,
  label: string,
  actions: PermissionActionEntry[] = [],
  state: PermissionState = 'allowed',
  extra: Partial<PermissionAreaEntry> = {}
): PermissionAreaEntry {
  return {
    id,
    label,
    description: `About ${label}`,
    floor: false,
    kind: 'state',
    actions,
    resolved: { state, source: 'preset', layer: 'default' },
    ...extra,
  };
}

export const ROOMS = area('rooms', 'Rooms', [
  action('rooms', 'rooms.create', 'Open a room'),
  action('rooms', 'rooms.archive', 'Archive a room'),
]);
export const TASKS = area('tasks', 'Tasks & schedules', [
  action('tasks', 'tasks.create', 'Create a schedule'),
]);

/** What the server answers: Trusted with nothing changed, unless told otherwise. */
export function answer(overview: Partial<PermissionsResponse>): PermissionsResponse {
  return {
    preset: 'trusted',
    defaults: { areas: {}, actions: {} },
    changeCount: 0,
    filesAndCommands: {
      stop: 'autonomy',
      presetStop: 'autonomy',
      runtimes: [],
      exceptions: [],
      followingAgentIds: [],
    },
    areas: [ROOMS, TASKS],
    exceptions: [],
    agentCount: 34,
    ...overview,
  };
}

export function renderList(
  overview: Partial<PermissionsResponse>,
  props: Partial<Parameters<typeof PermissionList>[0]> = {}
) {
  const transport = createMockTransport();
  vi.mocked(transport.getPermissions).mockResolvedValue(answer(overview));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  render(<PermissionList scope={{ kind: 'default' }} {...props} />, { wrapper });
  return transport;
}

/** Open one row by its name, and hand the row back. */
export async function openRow(id: string, name: RegExp) {
  const row = await screen.findByTestId(`permission-row-${id}`);
  await userEvent.click(within(row).getByRole('button', { name }));
  return row;
}

export const rowIds = (within_: HTMLElement) =>
  within(within_)
    .queryAllByTestId(/^permission-row-/)
    .map((row) => row.dataset.testid!.replace('permission-row-', ''));

export const actionTitles = (row: HTMLElement) =>
  within(row)
    .getAllByRole('radiogroup')
    .slice(1)
    .map((group) => group.getAttribute('aria-label'));
