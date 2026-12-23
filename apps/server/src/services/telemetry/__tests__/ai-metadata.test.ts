import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { traceRuntime } from '../trace-runtime.js';
import { initObservability, shutdownObservability } from '../otel.js';
import { SPAN, ATTR, GEN_AI, ALLOWED_ATTRIBUTE_KEYS } from '../attributes.js';
import {
  observeRuntimeTurn,
  setAiMetadataBridge,
  isAiBridgeEnabled,
  isAiObservabilityActive,
  type AiTurnMetadata,
} from '../ai-metadata.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../runtimes/codex/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../runtimes/opencode/runtime-constants.js';

/** Each runtime as the cost reading sees it: its id and its real declared capabilities. */
const RUNTIMES = {
  'claude-code': { type: 'claude-code', getCapabilities: () => CLAUDE_CODE_CAPABILITIES },
  opencode: { type: 'opencode', getCapabilities: () => OPENCODE_CAPABILITIES },
  codex: { type: 'codex', getCapabilities: () => CODEX_CAPABILITIES },
};

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-ai-obs-'));
}

/**
 * A turn that streams some text, then a terminal `session_status` carrying the
 * turn metadata — AND, crucially, extra content-shaped fields (`prompt`, `path`)
 * that a hostile or buggy runtime might attach. The harvest must ignore them.
 */
async function* craftedTurn(): AsyncGenerator<StreamEvent> {
  yield { type: 'text', data: 'leak me: /Users/dalton/.env SECRET' } as unknown as StreamEvent;
  // A tool call whose input and result are content: only its kind may survive.
  yield {
    type: 'tool_call_start',
    data: {
      toolCallId: 't1',
      toolName: 'Read',
      input: '/Users/dalton/secret.txt',
      status: 'running',
    },
  } as unknown as StreamEvent;
  yield {
    type: 'tool_result',
    data: { toolCallId: 't1', toolName: 'Read', result: 'SECRET', status: 'error' },
  } as unknown as StreamEvent;
  yield {
    type: 'session_status',
    data: {
      sessionId: 'sess-1',
      model: 'claude-opus-4-6',
      costUsd: 0.42,
      turnCostUsd: 0.42,
      turnInputTokens: 1500,
      turnOutputTokens: 300,
      // Content-shaped fields that must NEVER be harvested:
      prompt: 'summarize /Users/dalton/secret.txt',
      path: '/Users/dalton/secret.txt',
    },
  } as unknown as StreamEvent;
  yield { type: 'done', data: { sessionId: 'sess-1' } } as unknown as StreamEvent;
}

async function drain(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

afterEach(async () => {
  setAiMetadataBridge(null);
  await shutdownObservability();
});

describe('ai-metadata — span attributes (Plane 2, tracing on)', () => {
  it('sets gen_ai.* from the turn status and never lets content into the file', async () => {
    const home = tmpHome();
    const file = await initObservability({ debug: true, dorkHome: home, version: '1.0.0' });

    await drain(observeRuntimeTurn(RUNTIMES['claude-code'], 'sess-1', craftedTurn()));
    await shutdownObservability();

    const raw = fs.readFileSync(file!, 'utf-8');
    // No content leaked — not the path, not the "SECRET", not the crafted prompt.
    for (const secret of ['/Users/dalton', 'SECRET', 'secret.txt', 'summarize']) {
      expect(raw).not.toContain(secret);
    }

    const span = raw
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((s) => s.name === SPAN.RUNTIME_SEND_MESSAGE)!;
    const attrs = span.attributes as Record<string, unknown>;
    expect(attrs).toMatchObject({
      [ATTR.RUNTIME]: 'claude-code',
      [ATTR.SESSION_ID]: 'sess-1',
      [ATTR.EVENT_COUNT]: 5,
      [GEN_AI.SYSTEM]: 'claude-code',
      [GEN_AI.RESPONSE_MODEL]: 'claude-opus-4-6',
      [GEN_AI.USAGE_INPUT_TOKENS]: 1500,
      [GEN_AI.USAGE_OUTPUT_TOKENS]: 300,
      [GEN_AI.COST_USD]: 0.42,
    });
    // Every attribute key that reached the span is allowlisted (no content key).
    for (const key of Object.keys(attrs)) {
      expect(ALLOWED_ATTRIBUTE_KEYS.has(key)).toBe(true);
    }
  });
});

describe('ai-metadata — the opt-in bridge (Plane 1 Tier 2)', () => {
  it('is OFF by default: no bridge installed → observability inactive, nothing emitted', async () => {
    expect(isAiBridgeEnabled()).toBe(false);
    expect(isAiObservabilityActive()).toBe(false);

    // With nothing active, traceRuntime returns the identical runtime (zero overhead).
    const runtime = {
      type: 'claude-code',
      async *sendMessage() {
        /* no-op */
      },
    } as unknown as AgentRuntime;
    expect(traceRuntime(runtime)).toBe(runtime);
  });

  it('emits exactly one metadata object per turn, with ONLY allowlisted fields', async () => {
    const seen: AiTurnMetadata[] = [];
    setAiMetadataBridge((m) => seen.push(m));
    expect(isAiBridgeEnabled()).toBe(true);
    expect(isAiObservabilityActive()).toBe(true);

    await drain(observeRuntimeTurn(RUNTIMES['claude-code'], 'sess-1', craftedTurn()));

    expect(seen).toHaveLength(1);
    const meta = seen[0];
    expect(meta.runtime).toBe('claude-code');
    expect(meta.model).toBe('claude-opus-4-6');
    expect(meta.inputTokens).toBe(1500);
    expect(meta.outputTokens).toBe(300);
    expect(meta.costUsd).toBe(0.42);
    expect(typeof meta.latencyMs).toBe('number');
    expect(meta.latencyMs).toBeGreaterThanOrEqual(0);

    // The harvested object carries ONLY the known metadata keys — no content
    // field (prompt/path) from the crafted status event can appear.
    expect(Object.keys(meta).sort()).toEqual(
      [
        'costUsd',
        'failed',
        'inputTokens',
        'latencyMs',
        'model',
        'outputTokens',
        'runtime',
        'toolCalls',
      ].sort()
    );
    // The tool call is its kind, its time and its error flag; nothing it read or returned.
    expect(meta.failed).toBe(false);
    expect(meta.toolCalls).toEqual([
      { kind: 'read', latencyMs: expect.any(Number), isError: true },
    ]);
    const serialized = JSON.stringify(meta);
    for (const secret of ['/Users/dalton', 'secret.txt', 'summarize', 'SECRET']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("reports the turn's own cost, not the session's running cost, when the runtime splits them", async () => {
    const seen: AiTurnMetadata[] = [];
    setAiMetadataBridge((m) => seen.push(m));

    async function* splitTurn(): AsyncGenerator<StreamEvent> {
      yield {
        type: 'session_status',
        data: { sessionId: 's', costUsd: 0.008059, turnCostUsd: 0.003597, turnInputTokens: 3432 },
      } as unknown as StreamEvent;
      yield { type: 'done', data: { sessionId: 's' } } as unknown as StreamEvent;
    }
    await drain(observeRuntimeTurn(RUNTIMES['claude-code'], 's', splitTurn()));

    expect(seen[0].costUsd).toBe(0.003597);
  });

  it("reports no cost, rather than the session's running cost, when a running-cost runtime could not split the turn", async () => {
    const seen: AiTurnMetadata[] = [];
    setAiMetadataBridge((m) => seen.push(m));

    async function* unsplit(): AsyncGenerator<StreamEvent> {
      yield {
        type: 'session_status',
        data: { sessionId: 's', costUsd: 3.21 },
      } as unknown as StreamEvent;
      yield { type: 'done', data: { sessionId: 's' } } as unknown as StreamEvent;
    }
    await drain(observeRuntimeTurn(RUNTIMES['claude-code'], 's', unsplit()));
    await drain(observeRuntimeTurn(RUNTIMES.opencode, 's', unsplit()));
    // Read off the declaration, never the name: a runtime called claude-code that does not
    // declare a running total keeps its status cost too.
    await drain(
      observeRuntimeTurn(
        {
          type: 'claude-code',
          getCapabilities: () => ({
            ...CLAUDE_CODE_CAPABILITIES,
            costUsdIsRunningTotal: undefined,
          }),
        },
        's',
        unsplit()
      )
    );
    await drain(
      observeRuntimeTurn(
        {
          type: 'x',
          getCapabilities: () => {
            throw new Error('gone');
          },
        },
        's',
        unsplit()
      )
    );

    expect(seen[0]).not.toHaveProperty('costUsd');
    // A runtime whose status cost is not a running total keeps it.
    expect(seen[1].costUsd).toBe(3.21);
    expect(seen[2].costUsd).toBe(3.21);
    expect(seen[3].costUsd).toBe(3.21);
  });

  it('omits unknown fields when the runtime reports no model/tokens/cost', async () => {
    const seen: AiTurnMetadata[] = [];
    setAiMetadataBridge((m) => seen.push(m));

    async function* sparseTurn(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: { sessionId: 's' } } as unknown as StreamEvent;
    }
    await drain(observeRuntimeTurn(RUNTIMES.codex, 's', sparseTurn()));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      runtime: 'codex',
      latencyMs: expect.any(Number),
      failed: false,
      toolCalls: [],
    });
  });

  it('still fires the bridge on a thrown turn (finally path), then re-throws', async () => {
    const seen: AiTurnMetadata[] = [];
    setAiMetadataBridge((m) => seen.push(m));

    async function* throwingTurn(): AsyncGenerator<StreamEvent> {
      yield {
        type: 'session_status',
        data: { sessionId: 's', model: 'm', turnInputTokens: 10, turnOutputTokens: 2 },
      } as unknown as StreamEvent;
      throw new Error('boom');
    }

    await expect(
      drain(observeRuntimeTurn(RUNTIMES['claude-code'], 's', throwingTurn()))
    ).rejects.toThrow('boom');
    expect(seen).toHaveLength(1);
    expect(seen[0].inputTokens).toBe(10);
  });
});
