/**
 * The anonymous `chat_opened` usage event (DOR-5002): sent from the binding
 * write, once per session that write actually binds, naming only the kind of
 * chat. A second bind of the same session, and an origin that is not a new
 * conversation (a resume), send nothing. Runs the real resolver, like
 * `rekey-and-native.test.ts` beside it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { RuntimeRegistry } from '../../runtime-registry.js';
import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';
import { A_PERSON, createMockRuntime } from './runtime-registry.fixtures.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

describe('chat_opened usage event', () => {
  let db: Db;
  let registry: RuntimeRegistry;
  let events: TelemetryEventInput[];

  beforeEach(() => {
    db = createTestDb();
    registry = new RuntimeRegistry();
    registry.setDb(db);
    registry.register(createMockRuntime('claude-code'));
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => {
    setProductEventSink(null);
    db.$client.close();
  });

  it('reports a person’s new chat as direct, once, however often it is bound', async () => {
    expect(await registry.persistSessionRuntime('chat-1', 'claude-code', A_PERSON)).toBe(true);
    expect(events).toEqual([{ event: 'chat_opened', properties: { kind: 'direct' } }]);

    expect(await registry.persistSessionRuntime('chat-1', 'claude-code', A_PERSON)).toBe(false);
    expect(events).toHaveLength(1);
  });

  it('sends nothing for a session bound by a resume', async () => {
    expect(await registry.persistSessionRuntime('chat-2', 'claude-code', { kind: 'resume' })).toBe(
      true
    );
    expect(events).toEqual([]);
  });
});
