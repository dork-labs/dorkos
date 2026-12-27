/**
 * `GET /api/config` is `config.get` on the capability mount (DOR-4978). Every caller gets the same
 * fields; four describe the caller's own connection, and the server works those out from the
 * request that arrived, on the read's own path and on `/invoke` alike.
 */
import { describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { ServerConfigSchema } from '@dorkos/shared/schemas';
import { readSettingsCapability } from '../../../services/core/config/settings-read/settings-read-capability.js';
import { caller, server, useFreshConfigApp } from './config.fixtures.js';

/** What each caller is told about itself. */
const CALLERS = [
  ['this computer', undefined, true, true, 'local', { answerNeedsStepUp: false, onNetwork: false }],
  ['the network', 'lan', false, false, 'lan', { answerNeedsStepUp: true, onNetwork: true }],
  [
    'the tunnel',
    'own-tunnel',
    false,
    true,
    'tunnel',
    { answerNeedsStepUp: true, onNetwork: false },
  ],
  [
    'managed access',
    'managed',
    false,
    true,
    'managed',
    { answerNeedsStepUp: true, onNetwork: false },
  ],
] as const;

/** What a caller might send to be taken for the person at this computer. */
const CLAIMS = {
  isLocalCaller: true,
  onTrustedConnection: true,
  callerRoute: 'local',
  approvalAnswerContext: { answerNeedsStepUp: false, onNetwork: false },
};

/** The answer without the caller's own four fields, and without what moves between two reads. */
function aboutTheServer(body: Record<string, unknown>): Record<string, unknown> {
  const moving = [...Object.keys(CLAIMS), 'uptime', 'capacity'];
  return Object.fromEntries(Object.entries(body).filter(([key]) => !moving.includes(key)));
}

describe('GET /api/config, by caller', () => {
  useFreshConfigApp({ withRuntimes: true });

  it.each(CALLERS)(
    'tells %s about its own connection, and the same settings as anyone',
    async (_name, via, isLocalCaller, onTrustedConnection, callerRoute, approvalAnswerContext) => {
      const desk = await request(server).get('/api/config').expect(200);
      caller.arrivedVia = via;
      const path = await request(server)
        .get('/api/config')
        .query({ isLocalCaller: 'true', callerRoute: 'local' })
        .expect(200);

      expect(path.body).toMatchObject({ isLocalCaller, onTrustedConnection, callerRoute });
      expect(path.body.approvalAnswerContext).toEqual(approvalAnswerContext);
      expect(path.headers['cache-control']).toBe('no-store');
      expect(Object.keys(path.body)).toEqual(Object.keys(desk.body));
      expect(aboutTheServer(path.body)).toEqual(aboutTheServer(desk.body));
      // Nothing the document does not name goes out.
      expect(Object.keys(ServerConfigSchema.shape)).toEqual(
        expect.arrayContaining(Object.keys(path.body))
      );
    }
  );

  it.each(CALLERS)(
    'answers %s the same on /invoke, whatever the body claims',
    async (_name, via, isLocalCaller, onTrustedConnection, callerRoute, approvalAnswerContext) => {
      caller.arrivedVia = via;
      const path = await request(server).get('/api/config').expect(200);
      const invoked = await request(server)
        .post('/api/capabilities/config.get/invoke')
        .send(CLAIMS)
        .expect(200);

      const result = invoked.body;
      expect(result).toMatchObject({ isLocalCaller, onTrustedConnection, callerRoute });
      expect(result.approvalAnswerContext).toEqual(approvalAnswerContext);
      expect(aboutTheServer(result)).toEqual(aboutTheServer(path.body));
    }
  );

  it('has no agent tool, and refuses where there is no request to describe', async () => {
    expect(readSettingsCapability.surfaces.mcp).toBeUndefined();
    const { configDoorDeps } = await import('../../config.js');
    const { noopLogger } = await import('@dorkos/shared/logger');
    await expect(
      readSettingsCapability.invoke(
        { logger: noopLogger, defaultAgentDeps: configDoorDeps },
        {},
        {} as never
      )
    ).rejects.toMatchObject({ payload: { code: 'CONFIG_READ_NEEDS_REQUEST' } });
  });
});
