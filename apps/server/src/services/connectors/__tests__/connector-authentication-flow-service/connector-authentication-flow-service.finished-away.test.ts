import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectorAuthenticationFlows,
  connectorProviderInstances,
  connections,
  eq,
} from '@dorkos/db';
import { CONNECTOR_AUTHENTICATION_FLOW_TTL_MS } from '@dorkos/shared/connector-schemas';
import { ConnectorAuthenticationFlowService } from '../../resources/authentication-flow-service.js';
import { MANAGED_CLOUD_PROVIDER_TYPE } from '../../providers/managed/managed-cloud.js';
import { PendingSignInCheck, SignInRefresher } from '../../resources/sign-in-refresh.js';
import {
  GMAIL_START,
  NOW,
  OWNER,
  PROVIDER_ID,
  useAuthenticationFlowHarness,
} from './connector-authentication-flow-service.fixtures.js';

/**
 * A sign-in finished in the browser, with the person coming back through the
 * finishing page's link: Connections, with no sign-in id in the address and
 * no dialog open (DOR-5708). Opening Connections reads the list, and the
 * list read is what must record the account.
 */
describe('a sign-in finished away from the app', () => {
  const h = useAuthenticationFlowHarness();

  /** Record the harness's way as the one through the DorkOS account, or another. */
  function setWayType(type: string) {
    h.db
      .update(connectorProviderInstances)
      .set({ type })
      .where(eq(connectorProviderInstances.id, PROVIDER_ID))
      .run();
  }

  beforeEach(() => setWayType(MANAGED_CLOUD_PROVIDER_TYPE));

  /** The refresher the Connections list read waits on, over the harness's flows. */
  function connectionsPageRead(now: () => Date = () => NOW) {
    const refresher = new SignInRefresher({
      registry: h.registry,
      ways: { recheckWay: vi.fn() },
      pendingSignIns: new PendingSignInCheck({ db: h.db, flows: h.service, now }),
    });
    return refresher.refreshOnDemand(60_000);
  }

  it('shows the account when the person returns to Connections without the sign-in id', async () => {
    const started = await h.service.start(OWNER, {
      ...GMAIL_START,
      label: 'Work',
      idempotencyKey: 'key-entry-connect',
    });
    expect(started.state).toBe('pending');
    expect(h.db.select().from(connections).all()).toHaveLength(0);

    await connectionsPageRead();

    expect(h.db.select().from(connections).all()).toEqual([
      expect.objectContaining({ toolkit: 'gmail', label: 'Work', lifecycleState: 'connected' }),
    ]);
    expect(h.service.status(OWNER, started.flowId)).toMatchObject({
      state: 'connected',
      connectionId: expect.any(String),
    });
  });

  it('records the account once when the page that holds the sign-in id checks it at the same time', async () => {
    const started = await h.service.start(OWNER, { ...GMAIL_START, idempotencyKey: 'both' });

    const [byId] = await Promise.all([
      h.service.poll(OWNER, started.flowId),
      connectionsPageRead(),
    ]);

    expect(byId).toMatchObject({ state: 'connected' });
    expect(h.db.select().from(connections).all()).toHaveLength(1);
  });

  it('leaves a sign-in the person has not finished waiting', async () => {
    vi.spyOn(h.provider, 'pollConnect').mockResolvedValue({ status: 'pending' });
    const started = await h.service.start(OWNER, { ...GMAIL_START, idempotencyKey: 'unfinished' });

    await connectionsPageRead();

    expect(h.service.status(OWNER, started.flowId)).toMatchObject({ state: 'pending' });
    expect(h.db.select().from(connections).all()).toHaveLength(0);
  });

  it('leaves sign-ins through a way other than the DorkOS account to the page that holds them', async () => {
    // Some ways report an outage as a failed sign-in, and the test way says
    // "connected" the first time it is asked; a check nobody is watching must
    // not end a sign-in the person is still finishing.
    setWayType('test-connector');
    const poll = vi.spyOn(h.provider, 'pollConnect');
    const started = await h.service.start(OWNER, { ...GMAIL_START, idempotencyKey: 'byo' });

    await connectionsPageRead();

    expect(poll).not.toHaveBeenCalled();
    expect(h.service.status(OWNER, started.flowId)).toMatchObject({ state: 'pending' });
  });

  it('never records a sign-in past its time, even one the service says finished', async () => {
    const started = await h.service.start(OWNER, { ...GMAIL_START, idempotencyKey: 'too-late' });
    const poll = vi.spyOn(h.provider, 'pollConnect');
    const late = () => new Date(NOW.getTime() + CONNECTOR_AUTHENTICATION_FLOW_TTL_MS + 1);
    const lateService = new ConnectorAuthenticationFlowService({
      db: h.db,
      registry: h.registry,
      now: late,
    });
    const refresher = new SignInRefresher({
      registry: h.registry,
      ways: { recheckWay: vi.fn() },
      pendingSignIns: new PendingSignInCheck({ db: h.db, flows: lateService, now: late }),
    });

    await refresher.refreshOnDemand(60_000);

    expect(poll).not.toHaveBeenCalled();
    expect(h.db.select().from(connections).all()).toHaveLength(0);
    expect(h.db.select().from(connectorAuthenticationFlows).get()).toMatchObject({
      id: started.flowId,
      resultConnectionId: null,
    });
  });
});
