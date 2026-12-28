/**
 * Contract for Relay's doors on the capability mount with Relay off (DOR-4978):
 * a moved Relay path, and the same capability through `/invoke`, answer the
 * bare `/api` 404, exactly as the path answered when its hand routes were not
 * mounted (`routes/relay-prechecks.ts`). Split from
 * `relay-groups.contract.test.ts`, which is over its line budget.
 */
import { problemBody } from '@dorkos/http-kit';
import { contractSuite } from './harness.js';

/** The `/api` 404 a path no route serves answers (`http/unclaimed.ts`). */
const NOT_FOUND = problemBody('not_found', {
  detail: 'This server has no API route at that path.',
});

const JSON_BODY = { headers: { 'content-type': 'application/json' }, body: '{}' };

contractSuite(
  'Relay’s doors on the mount with Relay off',
  [
    {
      name: 'GET /api/relay/messages answers the /api 404',
      path: '/api/relay/messages',
      expect: { status: 404, body: NOT_FOUND },
    },
    {
      name: 'its /invoke answers the same 404',
      method: 'POST',
      path: '/api/capabilities/relay.list_messages/invoke',
      ...JSON_BODY,
      expect: { status: 404, body: NOT_FOUND },
    },
    {
      name: 'a delivery status answers the /api 404 before it checks the message id',
      path: '/api/relay/messages/not-an-id/status',
      expect: { status: 404, body: NOT_FOUND },
    },
    {
      name: 'a connection door answers the /api 404',
      method: 'POST',
      path: '/api/relay/adapters/reloads',
      ...JSON_BODY,
      expect: { status: 404, body: NOT_FOUND },
    },
    {
      name: 'its /invoke answers the same 404',
      method: 'POST',
      path: '/api/capabilities/relay.reload_connections/invoke',
      ...JSON_BODY,
      expect: { status: 404, body: NOT_FOUND },
    },
  ],
  { env: { DORKOS_RELAY_ENABLED: 'false' } }
);
