/** The settings door distinguishes an unsupported remote write from a hidden chat. */
import { expect, it } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import {
  forwardingFixture,
  HOST,
} from '../../services/core/hub-relay/forwarding-runtime/__tests__/forwarding-fixture.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { ChatComputerBindings } from '../../services/runs/remote-runs/chat-bindings.js';
import { cwd, harness, makeOwnerRoomSeat, row } from './sessions-person-birth.fixture.js';

it.each(['legacy', 'minted'] as const)(
  'refuses a settings change on a %s remote seat without changing its ownership',
  async (kind) => {
    const { sessionId, pendingBirth } = makeOwnerRoomSeat(kind, 'remote-' + kind);
    const birth = pendingBirth();
    const db = harness.db();
    const bindings = new ChatComputerBindings(db);
    const { forwarding } = forwardingFixture(
      new FakeAgentRuntime('test'),
      undefined,
      (id) => row(id)?.runtime ?? null
    );
    db.transaction(() => {
      bindings.bind({
        sessionId,
        hostId: `dork:host:${HOST}`,
        agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
        runtimeType: 'test',
        boundAt: new Date().toISOString(),
      });
      const runtime = forwarding.type;
      db.insert(sessionMetadata)
        .values({ sessionId, runtime, createdAt: new Date().toISOString() })
        .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: { runtime } })
        .run();
    });
    const before = row(sessionId);
    runtimeRegistry.registerForwarding(forwarding);
    try {
      const response = await harness
        .call('patch', `/api/sessions/${sessionId}`)
        .query({ cwd })
        .send({ fastMode: true });
      if (kind === 'minted') {
        expect(response.status).toBe(404);
        expect(response.body.code).toBe('session_not_found');
      } else {
        expect(response.status).toBe(501);
        expect(response.body).toMatchObject({
          code: 'not_supported',
          detail: expect.stringContaining('another computer'),
        });
      }
      expect(row(sessionId)).toEqual(before);
      expect(pendingBirth()).toEqual(birth);
    } finally {
      runtimeRegistry.unregisterForwarding(forwarding.type);
    }
  }
);
