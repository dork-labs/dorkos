/**
 * The unattended-power ladder for scheduled runs (spec `full-power-defaults`,
 * D6), asked through the computer's `launchFacts` read (spec
 * `turns-survive-restarts` §3.4.1, T17c).
 *
 * The computer is a stand-in that resolves a stored stop to a mode id with the
 * real resolver over the real shipped capability profiles, so a change to Claude
 * Code's declared order shows up here rather than in production. What this file
 * holds is what the scheduler does with the answer: which runtime it asks about
 * and what it falls back to.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { installReads } from '../../runs/__tests__/computer-reads.fixture.js';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import { USER_CONFIG_DEFAULTS, type UserConfig } from '@dorkos/shared/config-schema';
import { resolveUnattendedPermissionMode } from '../../session/resolution/resolve-session-defaults.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../runtimes/codex/runtime-constants.js';
import { TEST_MODE_CAPABILITIES } from '../../runtimes/test-mode/runtime-constants.js';
import {
  capabilitiesForTaskRuntime,
  resolveScheduledRunPermissionMode,
  SCHEDULED_RUN_FALLBACK_MODE,
} from '../scheduled-run-power.js';

/** The stored `runtimes` block, with one section's fields replaced. */
function runtimes(overrides: Partial<UserConfig['runtimes']> = {}): UserConfig['runtimes'] {
  return { ...USER_CONFIG_DEFAULTS.runtimes, ...overrides };
}

/** A registry stand-in over an explicit set of registered runtimes. */
const registry = (registered: Record<string, RuntimeCapabilities>, dflt: string) => ({
  getAllCapabilities: () => registered,
  getDefaultType: () => dflt,
  has: (type: string) => Object.hasOwn(registered, type),
});

/** The computer, answering `launchFacts` for the registered runtimes under one stored config. */
function computerWith(
  registered: Record<string, RuntimeCapabilities>,
  config: UserConfig['runtimes']
): void {
  const face: ComputerLaunchReads = {
    launchFacts: async (question) => {
      const runtime = question.runtime ?? 'claude-code';
      const capabilities = Object.hasOwn(registered, runtime) ? registered[runtime] : undefined;
      const mode = resolveUnattendedPermissionMode({ capabilities, runtimes: config });
      return {
        runtime,
        runtimeKnown: capabilities !== undefined,
        runtimesReady: true,
        stop: null,
        ...(mode !== undefined ? { mode } : {}),
      };
    },
  };
  installReads(face as ComputerLaunchReads);
}

afterEach(() => installReads(undefined));

const CLAUDE = { 'claude-code': CLAUDE_CODE_CAPABILITIES };

describe('resolveScheduledRunPermissionMode', () => {
  it('is exactly acceptEdits when no stop is configured', async () => {
    // The byte-for-byte regression. With no stop at either tier, a scheduled
    // run gets what every scheduled run has always got, and this is the
    // assertion that says so — a value, not a variable. A fresh install ships
    // the global stop at Full autonomy (ADR 261006-225605), so it is unset here.
    computerWith(CLAUDE, runtimes({ defaultTrustStop: null }));
    expect(await resolveScheduledRunPermissionMode({ runtime: 'claude-code' })).toBe('acceptEdits');
    expect(SCHEDULED_RUN_FALLBACK_MODE).toBe('acceptEdits');
  });

  it("lands on the runtime's own autonomy mode when the operator is at full power", async () => {
    computerWith(CLAUDE, runtimes({ defaultTrustStop: 'autonomy' }));
    expect(await resolveScheduledRunPermissionMode({ runtime: 'claude-code' })).toBe(
      'bypassPermissions'
    );
  });

  it("lets the runtime's own override beat the global stop", async () => {
    computerWith(
      CLAUDE,
      runtimes({
        defaultTrustStop: 'autonomy',
        claudeCode: { ...USER_CONFIG_DEFAULTS.runtimes.claudeCode, defaultTrustStop: 'ask' },
      })
    );
    expect(await resolveScheduledRunPermissionMode({ runtime: 'claude-code' })).toBe('default');
  });

  it('falls back when the target runtime is not registered at all', async () => {
    // A test-mode boot, and any boot where claude-code failed to register. No
    // profile means no way to name a mode, and guessing one would be worse than
    // the constant.
    computerWith({}, runtimes({ defaultTrustStop: 'autonomy' }));
    expect(await resolveScheduledRunPermissionMode({ runtime: 'claude-code' })).toBe('acceptEdits');
  });

  it('falls back when the computer gives no answer at all', async () => {
    installReads(undefined);
    expect(await resolveScheduledRunPermissionMode({ runtime: 'claude-code' })).toBe(
      SCHEDULED_RUN_FALLBACK_MODE
    );
  });

  it('reaches a mode in the NAMED runtime’s own vocabulary, not the default’s', async () => {
    // At one stop, two runtimes can call the answer different things, and a task
    // started in the wrong runtime's spelling gets a mode its runtime does not
    // have. `test-mode` demonstrates it, deliberately: Claude Code and Codex
    // agree on all three ids today, so Codex would pass whether or not this
    // function read the named runtime at all.
    const both = { ...CLAUDE, 'test-mode': TEST_MODE_CAPABILITIES };
    computerWith(both, runtimes({ defaultTrustStop: 'autonomy' }));
    const shared = registry(both, 'claude-code');
    expect(
      await resolveScheduledRunPermissionMode({ runtime: 'test-mode', registry: shared })
    ).toBe('always-allow');
    expect(await resolveScheduledRunPermissionMode({ runtime: null, registry: shared })).toBe(
      'bypassPermissions'
    );
  });
});

/**
 * Which runtime's vocabulary a mode id is read in, for the create path — the one
 * caller that has a runtime NAME and no run to resolve (DOR-1615).
 *
 * This replaced a `TASK_RUNTIME = 'claude-code'` constant. That constant was an
 * honest description of a scheduler whose runtime was fixed at boot; a task
 * carries its own now, and a mode id is not portable between them.
 */
describe('capabilitiesForTaskRuntime', () => {
  it('answers undefined for a runtime that is not registered, rather than guessing', () => {
    // Which lands on the fallback mode. Guessing another runtime's profile would
    // map an operator's trust stop through a vocabulary the run will never use.
    const profile = capabilitiesForTaskRuntime(
      'codex',
      registry({ 'claude-code': CLAUDE_CODE_CAPABILITIES }, 'claude-code')
    );
    expect(profile).toBeUndefined();
  });

  it('resolves a runtime through its own profile rather than the default’s', () => {
    // …and Codex, whose ids coincide with Claude Code's, still resolves through
    // ITS OWN profile rather than the default's.
    expect(
      capabilitiesForTaskRuntime(
        'codex',
        registry(
          { 'claude-code': CLAUDE_CODE_CAPABILITIES, codex: CODEX_CAPABILITIES },
          'claude-code'
        )
      )
    ).toBe(CODEX_CAPABILITIES);
  });
});
