import { expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { lastTurnLevelOf } from '../../../core/turn-power/turn-levels.js';
import { fromTheWeb, record } from '../../../runs/__tests__/hand-over-now.fixture.js';
import { CODEX_APP_SERVER_PERMISSION_MODES } from '../../../runtimes/codex/runtime-constants.js';
import { DOE_CAPABILITIES } from '../../../runtimes/doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../runtimes/opencode/runtime-constants.js';
import {
  mountNotification,
  useNotificationDeliveryFixture,
} from './notification-delivery.fixture.js';
import { now as fixtureNow } from './subscription-service.fixtures.js';

useNotificationDeliveryFixture();

it.each([
  ['codex', CODEX_APP_SERVER_PERMISSION_MODES],
  ['doe', DOE_CAPABILITIES.permissionModes],
  ['opencode', OPENCODE_CAPABILITIES.permissionModes],
] as const)(
  'keeps a %s notification in its chat after the saved mode changes',
  async (type, modes) => {
    const runtime = new FakeAgentRuntime(type);
    runtime.getCapabilities.mockReturnValue({
      ...runtime.getCapabilities(),
      permissionModes: modes,
    });
    runtime.getInternalSessionId.mockReturnValue(undefined);
    async function* reply(): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', data: { text: 'Fixture reply' } };
      yield { type: 'done', data: {} };
    }
    runtime.withScenarios([reply, reply, reply]);
    const delivery = await mountNotification(runtime);
    const { sessionId } = await delivery.turn('First event', fixtureNow);
    expect(runtimeRegistry.storedPermissionModeOf(sessionId)).toBeNull();

    await runtimeRegistry.saveSessionSettings(sessionId, { permissionMode: 'bypassPermissions' });
    const notification = await delivery.turn('Second event', '2026-09-07T12:05:00.000Z');
    expect(notification.sessionId).toBe(sessionId);
    expect(lastTurnLevelOf(sessionId)).toMatchObject({
      asks: 'always',
      reach: 'edit',
      outsider: true,
    });
    expect(runtimeRegistry.storedPermissionModeOf(sessionId)).toBe('bypassPermissions');
    expect(delivery.bind).toHaveBeenCalledTimes(1);

    const owner = await record.handOver({
      ...fromTheWeb(sessionId, 'My next turn'),
      origin: { kind: 'session-relay' },
    });
    expect(owner.kind).toBe('handed');
    await expect.poll(() => record.store.get(owner.runId)?.ending).toBe('completed');
    expect(lastTurnLevelOf(sessionId)).toMatchObject({ asks: 'never', reach: 'everything' });
    expect(runtimeRegistry.storedPermissionModeOf(sessionId)).toBe('bypassPermissions');
    expect(runtime.sendMessage.mock.calls.map(([id]) => id)).toEqual([
      sessionId,
      sessionId,
      sessionId,
    ]);
  }
);
