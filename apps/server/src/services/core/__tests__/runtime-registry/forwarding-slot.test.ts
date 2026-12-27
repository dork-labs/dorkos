/**
 * The registry's second slot (spec `space-computer-contract` §6.2, step W8;
 * the architect's rows): forwarding runtimes are seen by `get`, `has` and
 * `resolveForSession` only, the `remote:` prefix is reserved both ways, and
 * the default is never one.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata } from '@dorkos/db';
import { RuntimeRegistry } from '../../runtime-registry.js';
import { applyConfiguredDefaultRuntime } from '../../runtime-seam/runtime-defaults.js';
import { createMockRuntime } from './runtime-registry.fixtures.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const REMOTE = 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:claude-code';
const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';

describe('the forwarding slot', () => {
  let registry: RuntimeRegistry;

  beforeEach(() => {
    registry = new RuntimeRegistry();
    registry.register(createMockRuntime('claude-code'));
  });

  it('refuses a local runtime under the reserved prefix, and a forwarding one under any other', () => {
    expect(() => registry.register(createMockRuntime(REMOTE))).toThrow(/other slot/);
    expect(() => registry.registerForwarding(createMockRuntime('codex'))).toThrow(/other slot/);
  });

  it('is seen by get, has and resolveForSession, and by no list of this computer’s runtimes', async () => {
    const forwarding = createMockRuntime(REMOTE);
    registry.registerForwarding(forwarding);
    const db = createTestDb();
    registry.setDb(db);
    db.insert(sessionMetadata)
      .values({ sessionId: CHAT, runtime: REMOTE, createdAt: '2026-12-01T00:00:00.000Z' })
      .run();

    expect(registry.get(REMOTE)).toBe(forwarding);
    expect(registry.has(REMOTE)).toBe(true);
    expect(await registry.resolveForSession(CHAT)).toBe(forwarding);
    expect(registry.listRuntimes().map((runtime) => runtime.type)).toEqual(['claude-code']);
    expect(Object.keys(registry.getAllCapabilities())).toEqual(['claude-code']);
    expect(registry.listForwardingRuntimes()).toEqual([forwarding]);
  });

  it('never makes a forwarding runtime the default', () => {
    registry.registerForwarding(createMockRuntime(REMOTE));
    expect(() => registry.setDefault(REMOTE)).toThrow();
    expect(registry.getDefaultType()).toBe('claude-code');
  });

  it('keeps the built-in default when the setting names one, at boot and on a settings write (S2)', () => {
    registry.registerForwarding(createMockRuntime(REMOTE));
    expect(applyConfiguredDefaultRuntime(registry, REMOTE)).toBe(false);
    expect(registry.getDefaultType()).toBe('claude-code');
  });

  it('makes one on demand through its resolver, and only for the reserved prefix', () => {
    const asked: string[] = [];
    registry.setForwardingResolver((type) => {
      asked.push(type);
      registry.registerForwarding(createMockRuntime(type));
    });
    expect(registry.get(REMOTE).type).toBe(REMOTE);
    expect(registry.has('codex')).toBe(false);
    expect(asked).toEqual([REMOTE]);
  });
});
