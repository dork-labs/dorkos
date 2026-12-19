/**
 * Pins the AI run summary's `$ai_provider` list to the runtime ids the server
 * can register (`CONNECTOR_RUNTIMES`, the list every production runtime's
 * `type` is drawn from), so a new runtime cannot go missing from AI run
 * summaries without a red build.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { TELEMETRY_RUNTIMES } from '@dorkos/shared/telemetry-product-events';

import {
  CONNECTOR_RUNTIMES,
  type ConnectorRuntime,
} from '../../services/core/connections-lease/principal-types.js';
import { AI_PROVIDER_BY_RUNTIME } from '../../services/telemetry/reporters/ai-trace-events.js';
import type { ClaudeCodeRuntime } from '../../services/runtimes/claude-code/claude-code-runtime.js';
import type { CodexRuntime } from '../../services/runtimes/codex/codex-runtime.js';
import type { DoeRuntime } from '../../services/runtimes/doe/doe-runtime.js';
import type { OpenCodeRuntime } from '../../services/runtimes/opencode/opencode-runtime.js';

describe('AI run summary providers', () => {
  it('every production runtime registers under an id the runtime list names', () => {
    expectTypeOf<ClaudeCodeRuntime['type']>().toExtend<ConnectorRuntime>();
    expectTypeOf<CodexRuntime['type']>().toExtend<ConnectorRuntime>();
    expectTypeOf<OpenCodeRuntime['type']>().toExtend<ConnectorRuntime>();
    expectTypeOf<DoeRuntime['type']>().toExtend<ConnectorRuntime>();
  });

  it('maps every runtime id the list names, and only those', () => {
    expect(Object.keys(AI_PROVIDER_BY_RUNTIME).sort()).toEqual([...CONNECTOR_RUNTIMES].sort());
  });

  it('maps each runtime to a provider the registry lists, and lists none unused', () => {
    const providers = new Set(Object.values(AI_PROVIDER_BY_RUNTIME));
    expect([...providers].sort()).toEqual([...TELEMETRY_RUNTIMES].sort());
  });
});
