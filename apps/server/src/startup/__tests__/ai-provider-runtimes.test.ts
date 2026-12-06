/**
 * Pins the AI run summary's `$ai_provider` list to the runtimes the server
 * registers outside tests (`startup/runtimes.ts`, `startup/computers.ts`), so a
 * new runtime cannot go missing from AI run summaries without a red build.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { AI_PROVIDER_RUNTIMES } from '@dorkos/shared/telemetry-events';

import { AI_PROVIDER_BY_RUNTIME } from '../../services/telemetry/reporters/ai-metadata-reporter.js';
import type { ClaudeCodeRuntime } from '../../services/runtimes/claude-code/claude-code-runtime.js';
import type { CodexRuntime } from '../../services/runtimes/codex/codex-runtime.js';
import type { DoeRuntime } from '../../services/runtimes/doe/doe-runtime.js';
import type { OpenCodeRuntime } from '../../services/runtimes/opencode/opencode-runtime.js';

/** Every `type` a production runtime class can register under. */
type ProductionRuntimeId =
  ClaudeCodeRuntime['type'] | CodexRuntime['type'] | OpenCodeRuntime['type'] | DoeRuntime['type'];

describe('AI run summary providers', () => {
  it('maps every production runtime id, and only those', () => {
    expectTypeOf<keyof typeof AI_PROVIDER_BY_RUNTIME>().toEqualTypeOf<ProductionRuntimeId>();
    expect(Object.keys(AI_PROVIDER_BY_RUNTIME).sort()).toEqual(
      ['claude-code', 'codex', 'computer-local', 'doe', 'opencode'].sort()
    );
  });

  it('maps each runtime to a provider the registry lists, and lists none unused', () => {
    const providers = new Set(Object.values(AI_PROVIDER_BY_RUNTIME));
    for (const provider of providers) expect(AI_PROVIDER_RUNTIMES).toContain(provider);
    expect([...providers].sort()).toEqual([...AI_PROVIDER_RUNTIMES].sort());
  });
});
