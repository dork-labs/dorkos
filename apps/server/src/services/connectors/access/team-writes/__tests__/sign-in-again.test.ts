/**
 * What a new sign-in does to an account's team-writes yes. All names are made up.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connections, createDb, eq, runMigrations, type Db } from '@dorkos/db';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import type { ConnectedAccount } from '@dorkos/shared/connector-provider';
import { ConnectorRegistry } from '../../../registry.js';
import { setTeamWritesActivity } from '../../team-writes-store.js';
import { readSyncBar } from '../sync-bar.js';
import { saveCleanRows } from './sync-rows.fixtures.js';

const NOW = '2026-12-28T12:00:00.000Z';
const YES = { teamWritesConfirmedAt: NOW, teamWritesDismissedAt: NOW };

describe('signing in again', () => {
  const emit = vi.fn();
  let db: Db;
  let registry: ConnectorRegistry;
  let provider: FakeConnectorProvider;
  let garden: ConnectedAccount;
  let kitchen: ConnectedAccount;

  async function connect(label: string): Promise<ConnectedAccount> {
    const { flowId } = await provider.startConnect('linear', { label });
    const account = registry.recordConnect(provider, (await provider.pollConnect(flowId)).account!);
    saveCleanRows(db, account.id, 20);
    db.update(connections).set(YES).where(eq(connections.id, account.id)).run();
    return account;
  }

  const switchOf = (id: string) => {
    const { teamWritesConfirmedAt, teamWritesDismissedAt } = connections;
    return db
      .select({ teamWritesConfirmedAt, teamWritesDismissedAt })
      .from(connections)
      .where(eq(connections.id, id))
      .get();
  };

  beforeEach(async () => {
    db = createDb(':memory:');
    runMigrations(db);
    registry = new ConnectorRegistry({ db });
    provider = new FakeConnectorProvider({
      toolkits: [{ slug: 'linear', displayName: 'Linear', authKind: 'oauth2' }],
    });
    registry.register(provider);
    garden = await connect('garden');
    kitchen = await connect('kitchen');
    emit.mockReset();
    setTeamWritesActivity({ emit });
  });
  afterEach(() => setTeamWritesActivity(undefined));

  it('ends that account’s yes and its proof, and leaves the other account alone', async () => {
    const again = (await provider.listAccounts()).find((account) => account.label === 'garden')!;
    expect(registry.recordConnect(provider, again).id).toBe(garden.id);
    expect(switchOf(garden.id)).toEqual({
      teamWritesConfirmedAt: null,
      teamWritesDismissedAt: null,
    });
    expect(readSyncBar(db, garden.id)).toMatchObject({ met: false, linkedIssues: 0, teams: 0 });
    expect(switchOf(kitchen.id)).toEqual(YES);
    expect(readSyncBar(db, kitchen.id).met).toBe(true);
  });

  it('says so once in Activity, and only when there was a yes to end', async () => {
    const again = (await provider.listAccounts()).find((account) => account.label === 'garden')!;
    registry.recordConnect(provider, again);
    registry.recordConnect(provider, again);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0]).toMatchObject({
      resourceId: garden.id,
      summary:
        'Agents you made ask again before changing issues and comments in Linear (garden), because it was signed in to again',
    });
  });

  it('signs in all the same when the line can’t be written', async () => {
    emit.mockRejectedValue(new Error('disk full'));
    const again = (await provider.listAccounts()).find((account) => account.label === 'garden')!;
    expect(registry.recordConnect(provider, again).id).toBe(garden.id);
    expect(switchOf(garden.id)?.teamWritesConfirmedAt).toBeNull();
  });

  it('keeps both when DorkOS only refreshes the sign-in', async () => {
    await registry.refreshSignIns();
    expect(switchOf(garden.id)).toEqual(YES);
    expect(readSyncBar(db, garden.id).met).toBe(true);
  });
});
