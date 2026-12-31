/**
 * A connected app's two write switches, mocked: writes back (DOR-4794) and team writes. Both are
 * off for every connection, and every change succeeds with the state it asked for. The mock
 * remembers each change, so a read after it (a refetch) answers what was set.
 *
 * @module test-utils/mock-connector-writes-back-transport
 */
import { vi } from 'vitest';
import type {
  ConnectorTeamWritesState,
  ConnectorWritesBackChangeRequest,
  ConnectorWritesBackRead,
} from '@dorkos/shared/connector-exclusion-schemas';
import type { Transport } from '@dorkos/shared/transport';

/** The time a mocked change says it was made. */
const ATTESTED_AT = '2026-11-19T12:00:00.000Z';

/** One connection's writes-back switch: offered (a Linear account, say) and off, unless overridden. */
export function writesBackState(
  connectionId: string,
  overrides: Partial<ConnectorWritesBackRead> = {}
): ConnectorWritesBackRead {
  return {
    connectionId,
    writesBackUnasked: false,
    writesBackAttestedAt: null,
    supported: true,
    ...overrides,
  };
}

/** One connection's team-writes switch: checked, ready and off, unless overridden. */
export function teamWritesState(
  connectionId: string,
  overrides: Partial<ConnectorTeamWritesState> = {}
): ConnectorTeamWritesState {
  return {
    connectionId,
    teamWritesUnasked: false,
    teamWritesConfirmedAt: null,
    supported: true,
    ready: true,
    severalAccounts: false,
    check: null,
    checkUnreadable: false,
    ...overrides,
  };
}

/**
 * Mocks for the switches' methods, sharing one in-memory store: `get` answers
 * what a change last stored for that connection, off until then. Team writes is
 * left out of a read until it is changed, as an older server leaves it out.
 */
export function createMockConnectorWritesBackTransport(): Pick<
  Transport,
  | 'getConnectorWritesBack'
  | 'setConnectorWritesBack'
  | 'setConnectorTeamWrites'
  | 'dismissConnectorTeamWritesOffer'
> {
  const stored = new Map<string, ConnectorWritesBackRead>();
  const read = (connectionId: string) => stored.get(connectionId) ?? writesBackState(connectionId);
  return {
    getConnectorWritesBack: vi
      .fn()
      .mockImplementation(async (connectionId: string) => read(connectionId)),
    setConnectorWritesBack: vi
      .fn()
      .mockImplementation(
        async (connectionId: string, change: ConnectorWritesBackChangeRequest) => {
          const before = read(connectionId);
          const { teamWrites, ...after } = {
            ...before,
            writesBackUnasked: change.writesBackUnasked,
            writesBackAttestedAt: change.writesBackUnasked ? ATTESTED_AT : null,
          };
          stored.set(connectionId, { ...after, ...(teamWrites && { teamWrites }) });
          return { ...after, changed: before.writesBackUnasked !== after.writesBackUnasked };
        }
      ),
    setConnectorTeamWrites: vi
      .fn()
      .mockImplementation(async (connectionId: string, on: boolean) => {
        const before = read(connectionId);
        const change = {
          teamWritesUnasked: on,
          teamWritesConfirmedAt: on ? ATTESTED_AT : null,
        };
        stored.set(connectionId, {
          ...before,
          teamWrites: teamWritesState(connectionId, { ...before.teamWrites, ...change }),
        });
        return {
          connectionId,
          ...change,
          supported: true,
          ready: true,
          changed: (before.teamWrites?.teamWritesUnasked ?? false) !== on,
        };
      }),
    dismissConnectorTeamWritesOffer: vi.fn().mockImplementation(async (connectionId: string) => ({
      connectionId,
      teamWritesDismissedAt: ATTESTED_AT,
      changed: true,
    })),
  };
}
