/**
 * An agent computer registers OpenCode and nothing else (DOR-2940), whatever
 * the config turns on: Claude Code and Codex sign in with a person's own
 * account, which an agent computer never holds. The registry is the real
 * one; every runtime class is a stub of its type, so the case reads what a
 * person would see in the runtime list.
 *
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { lexWithoutComments } from '../../../../../scripts/lib/code-only.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

// `currentServerRole()` reads this, so the real role module decides.
const env = vi.hoisted(() => ({ DORKOS_SERVER_ROLE: 'agent-computer' }));
// The configured default; a case points it at the runtime its hook registers.
const runtimesConfig = vi.hoisted(() => ({ default: 'claude-code' }));
vi.mock('../../env.js', () => ({ env }));
vi.mock('../../lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logError: (err: unknown) => ({ err }),
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    // Every optional runtime switched on, so only the role can leave one out.
    get: () => ({
      codex: { enabled: true, transport: 'sdk' },
      opencode: { enabled: true },
      doe: { enabled: true },
      default: runtimesConfig.default,
    }),
    onChange: () => () => {},
  },
}));
vi.mock('../../services/core/auth/cloud-link.js', () => ({ initCloudLinkManager: vi.fn() }));
vi.mock('../../services/core/cloud/credits-relay.js', () => ({
  startCreditsRelay: vi.fn(async () => null),
}));
vi.mock('../../services/session/attachments/index.js', () => ({
  LocalSessionAttachmentStore: class {},
  setSessionAttachmentStore: vi.fn(),
}));

/** Each stub runtime's type, in the order the stubs were built. */
const built = vi.hoisted((): string[] => []);

/** A runtime stub of one type. */
function stubRuntime(type: string) {
  return class {
    readonly type = type;
    constructor() {
      built.push(type);
    }
    setSessionSettings(): void {}
    warmup = async () => undefined;
    refreshActivatedPlugins = async () => undefined;
    hydrateSessions = async () => undefined;
  };
}
vi.mock('../../services/runtimes/claude-code/claude-code-runtime.js', () => ({
  ClaudeCodeRuntime: stubRuntime('claude-code'),
}));
vi.mock('../../services/runtimes/codex/index.js', () => ({
  CodexRuntime: stubRuntime('codex'),
  CodexThreadMap: class {},
}));
vi.mock('../../services/runtimes/codex/transport/index.js', () => ({
  resolveCodexTransport: () => 'sdk',
}));
vi.mock('../../services/runtimes/doe/index.js', () => ({ DoeRuntime: stubRuntime('doe') }));
const useCustody = vi.hoisted(() => vi.fn());
vi.mock('../../services/runtimes/opencode/index.js', () => ({
  OpenCodeRuntime: stubRuntime('opencode'),
  OpenCodeSessionMap: class {},
  openCodeServerManager: { usePlanners: vi.fn(), useCustody },
  planOpenCodeSidecar: vi.fn(),
  planOpenCodeTurn: vi.fn(),
}));

const { registerRuntimes } = await import('../runtimes.js');
const { runtimeRegistry } = await import('../../services/core/runtime-registry.js');
const { setTurnRulesAttach } =
  await import('../../services/core/runtime-seam/attach-turn-rules.js');
const { setTurnRulesReader } =
  await import('../../services/runtimes/shared/policy/turn-chosen-mode.js');
const { turnRulesOf } = await import('../../services/session/turn-port/turn-rules/holder.js');

const DEPS = { db: {} as never, dorkHome: '/tmp/dork', currentCreditsRelay: () => null };

const registeredTypes = (): string[] => runtimeRegistry.listRuntimes().map((r) => r.type);

describe('registering runtimes on an agent computer', () => {
  it('registers OpenCode alone, as the default', async () => {
    const registerHostRuntimes = vi.fn(async () => undefined);
    const result = await registerRuntimes({ ...DEPS, registerHostRuntimes });
    expect(registerHostRuntimes).not.toHaveBeenCalled();
    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(useCustody).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ start: expect.any(Function) })
      );
    }
    expect(registeredTypes()).toEqual(['opencode']);
    expect(runtimeRegistry.getDefaultType()).toBe('opencode');
    expect(result).toEqual({
      claudeRuntime: null,
      doeRuntime: null,
      relayAgentRuntime: null,
      creditsRelay: null,
    });
  });

  // Runs second, on the same registry: the control that shows the role, not
  // the config, left the others out above.
  it('registers Claude Code and Codex on a person`s own computer', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    await registerRuntimes(DEPS);
    expect(registeredTypes()).toEqual(expect.arrayContaining(['claude-code', 'codex', 'opencode']));
    env.DORKOS_SERVER_ROLE = 'agent-computer';
  });

  // Boot itself wires each turn's rules object (C16, C2): with the test setup's wiring taken
  // away, only `registerRuntimes` puts it back.
  it('wires the rules object: a registered runtime holds one per send, and refuses a send with no run', async () => {
    setTurnRulesAttach(null);
    setTurnRulesReader(null);
    await registerRuntimes(DEPS);
    let heldDuringTurn: unknown;
    runtimeRegistry.register({
      type: 'opencode',
      getCapabilities: () => ({ type: 'opencode', permissionModes: { values: [] } }),
      async *sendMessage(sessionId: string, _content: string, opts?: { runId?: string }) {
        heldDuringTurn = turnRulesOf(sessionId, opts!.runId!);
        yield { type: 'done', data: {} };
      },
    } as never);
    const runtime = runtimeRegistry.get('opencode');
    for await (const _event of runtime.sendMessage('boot-chat', 'hi', { runId: 'boot-run' })) {
      // drain
    }
    expect(heldDuringTurn).toMatchObject({ sessionId: 'boot-chat', runId: 'boot-run' });
    const noRun = runtime.sendMessage('boot-chat', 'hi');
    await expect(noRun.next()).rejects.toMatchObject({ code: 'turn_rules_refused' });
  });
});

describe('the full server’s host runtimes hook', () => {
  it('runs after the DorkOS runtime registers and before the configured default applies', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    runtimesConfig.default = 'host-made-up';
    const registerHostRuntimes = vi.fn(async () => {
      built.push('host');
      runtimeRegistry.register(new (stubRuntime('host-made-up'))() as never);
    });
    built.length = 0;
    try {
      const result = await registerRuntimes({ ...DEPS, registerHostRuntimes });
      expect(registerHostRuntimes).toHaveBeenCalledOnce();
      expect(registerHostRuntimes).toHaveBeenCalledWith(DEPS.dorkHome, expect.anything());
      expect(result.doeRuntime).not.toBeNull();
      // This run's own order: the registry is shared with the cases above.
      expect(built.indexOf('doe')).toBeGreaterThan(-1);
      expect(built.indexOf('host')).toBeGreaterThan(built.indexOf('doe'));
      // The default names the hook's runtime, so it applied after the hook ran.
      expect(runtimeRegistry.getDefaultType()).toBe('host-made-up');
    } finally {
      env.DORKOS_SERVER_ROLE = 'agent-computer';
      runtimesConfig.default = 'claude-code';
    }
  });

  it('is not reached through an import of the computer runtime', () => {
    const file = 'apps/server/src/startup/runtimes.ts';
    const { code } = lexWithoutComments(readFileSync(path.join(ROOT, file), 'utf8'), file);
    expect(code).not.toMatch(/['"]\.\/computers(\.js)?['"]/);
    expect(code).not.toMatch(/['"]\.\/computer-agent(\.js)?['"]/);
    expect(code).not.toContain('registerComputerRuntime');
    expect(code).toContain('registerHostRuntimes?.(');
  });
});
