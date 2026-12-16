/**
 * The operator's `gen_ai.*` trace span (DOR-5006): the names it uses, that its
 * numbers are the usage ledger's numbers for every runtime, and that nothing
 * but allowlisted metadata reaches the operator's own OTLP endpoint.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { createTurnUsageFold } from '../../../lib/telemetry-events/turn-usage-fold.js';
import type { StreamEvent } from '@dorkos/shared/types';
import { env } from '../../../env.js';
import { usageFactOf } from '../../session/turn-port/usage/run-usage.js';
import { initObservability, isTracingEnabled, shutdownObservability, startSpan } from '../otel.js';
import { observeRuntimeTurn } from '../ai-metadata.js';
import { ALLOWED_ATTRIBUTE_KEYS, GEN_AI, SPAN } from '../attributes.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../runtimes/codex/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../runtimes/opencode/runtime-constants.js';
import { DOE_CAPABILITIES } from '../../runtimes/doe/runtime-constants.js';

const status = (data: Record<string, unknown>): StreamEvent =>
  ({ type: 'session_status', data: { sessionId: 's', ...data } }) as unknown as StreamEvent;
const done = { type: 'done', data: { sessionId: 's' } } as unknown as StreamEvent;

/** One turn per runtime, shaped the way each runtime's mapper reports usage. */
const TURNS = {
  'claude-code': {
    provider: 'anthropic',
    capabilities: CLAUDE_CODE_CAPABILITIES,
    events: [
      status({ model: 'claude-sonnet-4-5', cacheReadTokens: 900, outputTokens: 40 }),
      status({
        model: 'claude-sonnet-4-5',
        costUsd: 2.5, // the session's running total, never this turn's
        turnCostUsd: 0.031,
        turnInputTokens: 1200,
        turnOutputTokens: 410,
        turnThinkingTokens: 120,
        turnCacheReadTokens: 18000,
        turnCacheCreationTokens: 640,
        terminalReason: 'completed',
      }),
      done,
    ],
  },
  // Codex reports no turn totals, so its span carries no token counts: the
  // ledger has none either. Its case still pins the provider.
  codex: {
    provider: 'openai',
    capabilities: CODEX_CAPABILITIES,
    events: [
      status({ outputTokens: 220, cacheReadTokens: 3000, terminalReason: 'completed' }),
      done,
    ],
  },
  // OpenCode reports one status per finished assistant message; a turn of two
  // messages sums them, and the same message announced twice counts once.
  opencode: {
    provider: 'opencode',
    capabilities: OPENCODE_CAPABILITIES,
    events: [
      status({
        model: 'gpt-5',
        costUsd: 0.01,
        outputTokens: 100,
        contextTokens: 500,
        cacheReadTokens: 300,
        cacheCreationTokens: 20,
      }),
      status({
        model: 'gpt-5',
        costUsd: 0.01,
        outputTokens: 100,
        contextTokens: 500,
        cacheReadTokens: 300,
        cacheCreationTokens: 20,
      }),
      status({
        model: 'gpt-5',
        costUsd: 0.02,
        outputTokens: 250,
        contextTokens: 900,
        cacheReadTokens: 700,
        cacheCreationTokens: 0,
      }),
      done,
    ],
  },
  doe: {
    provider: 'doe',
    capabilities: DOE_CAPABILITIES,
    events: [
      status({
        model: 'qwen3-coder',
        terminalReason: 'completed',
        turnInputTokens: 640,
        turnOutputTokens: 88,
        turnCostUsd: 0.004,
        costUsd: 0.09,
      }),
      done,
    ],
  },
} as const;

async function* replay(events: readonly StreamEvent[]): AsyncGenerator<StreamEvent> {
  yield* events;
}

async function drain(gen: AsyncGenerator<StreamEvent>): Promise<void> {
  for await (const _ of gen) void _;
}

function tmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-gen-ai-'));
}

afterEach(async () => {
  await shutdownObservability();
  vi.unstubAllEnvs();
  env.OTEL_EXPORTER_OTLP_ENDPOINT = undefined;
});

describe('GEN_AI names', () => {
  it('pins every name the span sends', () => {
    expect(GEN_AI).toEqual({
      OPERATION_NAME: 'gen_ai.operation.name',
      PROVIDER_NAME: 'gen_ai.provider.name',
      SYSTEM: 'gen_ai.system',
      CONVERSATION_ID: 'gen_ai.conversation.id',
      RESPONSE_MODEL: 'gen_ai.response.model',
      USAGE_INPUT_TOKENS: 'gen_ai.usage.input_tokens',
      USAGE_OUTPUT_TOKENS: 'gen_ai.usage.output_tokens',
      USAGE_CACHE_READ_INPUT_TOKENS: 'gen_ai.usage.cache_read.input_tokens',
      USAGE_CACHE_CREATION_INPUT_TOKENS: 'gen_ai.usage.cache_creation.input_tokens',
      USAGE_REASONING_OUTPUT_TOKENS: 'gen_ai.usage.reasoning.output_tokens',
      COST_USD: 'dorkos.gen_ai.cost_usd',
    });
  });
});

describe('the span carries the usage ledger’s numbers', () => {
  it.each(Object.entries(TURNS))('for %s', async (runtime, turn) => {
    const file = await initObservability({ debug: true, dorkHome: tmpHome(), version: '1.0.0' });
    const target = { type: runtime, getCapabilities: () => turn.capabilities };
    await drain(observeRuntimeTurn(target, 'sess-1', replay(turn.events)));
    await shutdownObservability();

    const span = fs
      .readFileSync(file!, 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { name: string; attributes: Record<string, unknown> })
      .find((s) => s.name === SPAN.RUNTIME_SEND_MESSAGE)!;

    const fold = createTurnUsageFold({
      runtime,
      isDorkosTool: () => false,
      costIsRunningTotal: turn.capabilities.costUsdIsRunningTotal === true,
    });
    for (const event of turn.events) fold.see(event);
    const fact = usageFactOf('01JZ0000000000000000000001', fold.harvest('finished', 0, false))!;

    const attrs = span.attributes;
    expect(attrs[GEN_AI.OPERATION_NAME]).toBe('invoke_agent');
    expect(attrs[GEN_AI.CONVERSATION_ID]).toBe('sess-1');
    expect(attrs[GEN_AI.SYSTEM]).toBe(runtime);
    expect(attrs[GEN_AI.PROVIDER_NAME]).toBe(turn.provider);
    expect({
      model: attrs[GEN_AI.RESPONSE_MODEL],
      inputTokens: attrs[GEN_AI.USAGE_INPUT_TOKENS],
      outputTokens: attrs[GEN_AI.USAGE_OUTPUT_TOKENS],
      cacheReadTokens: attrs[GEN_AI.USAGE_CACHE_READ_INPUT_TOKENS],
      cacheCreationTokens: attrs[GEN_AI.USAGE_CACHE_CREATION_INPUT_TOKENS],
      costUsd: attrs[GEN_AI.COST_USD],
    }).toEqual({
      model: fact.model,
      inputTokens: fact.inputTokens,
      outputTokens: fact.outputTokens,
      cacheReadTokens: fact.cacheReadTokens,
      cacheCreationTokens: fact.cacheCreationTokens,
      costUsd: fact.costUsd,
    });
  });

  it('sums OpenCode’s messages instead of keeping the last one', async () => {
    const file = await initObservability({ debug: true, dorkHome: tmpHome(), version: '1.0.0' });
    const target = { type: 'opencode', getCapabilities: () => OPENCODE_CAPABILITIES };
    await drain(observeRuntimeTurn(target, 's', replay(TURNS.opencode.events)));
    await shutdownObservability();

    const raw = fs.readFileSync(file!, 'utf-8');
    const attrs = (JSON.parse(raw.split('\n')[0]!) as { attributes: Record<string, unknown> })
      .attributes;
    expect(attrs[GEN_AI.USAGE_OUTPUT_TOKENS]).toBe(350);
    expect(attrs[GEN_AI.USAGE_CACHE_READ_INPUT_TOKENS]).toBe(1000);
    expect(attrs[GEN_AI.COST_USD]).toBeCloseTo(0.03);
    expect(attrs[GEN_AI.PROVIDER_NAME]).toBe('opencode');
  });

  it('names the pinned provider and the thinking share for Claude Code', async () => {
    const file = await initObservability({ debug: true, dorkHome: tmpHome(), version: '1.0.0' });
    const target = { type: 'claude-code', getCapabilities: () => CLAUDE_CODE_CAPABILITIES };
    await drain(observeRuntimeTurn(target, 's', replay(TURNS['claude-code'].events)));
    await shutdownObservability();

    const raw = fs.readFileSync(file!, 'utf-8');
    const attrs = (JSON.parse(raw.split('\n')[0]!) as { attributes: Record<string, unknown> })
      .attributes;
    expect(attrs[GEN_AI.PROVIDER_NAME]).toBe('anthropic');
    expect(attrs[GEN_AI.USAGE_REASONING_OUTPUT_TOKENS]).toBe(120);
    expect(attrs).not.toHaveProperty('dorkos.gen_ai.thinking_tokens');
  });
});

/** A stand-in for the operator's own collector: records every request body. */
async function fakeCollector(): Promise<{ url: string; bodies: string[]; close: () => void }> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf-8')));
    req.on('end', () => {
      bodies.push(body);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://localhost:${port}`, bodies, close: () => server.close() };
}

describe('the operator’s OTLP endpoint', () => {
  it('receives the gen_ai numbers and never a content key or content', async () => {
    const collector = await fakeCollector();
    try {
      env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url;
      vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', collector.url);
      await initObservability({ debug: false, dorkHome: tmpHome(), version: '1.0.0' });

      const target = { type: 'claude-code', getCapabilities: () => CLAUDE_CODE_CAPABILITIES };
      const withContent = [
        { type: 'text_delta', data: { text: 'PROMPT-SECRET' } } as unknown as StreamEvent,
        status({ turnInputTokens: 77, prompt: 'PROMPT-SECRET', path: '/tmp/PATH-SECRET' }),
        done,
      ];
      await drain(observeRuntimeTurn(target, 'sess-otlp', replay(withContent)));
      // A seam that sets a content key by mistake: dropped before export.
      const span = startSpan(SPAN.TASK_RUN, { 'gen_ai.input.messages': 'PROMPT-SECRET' });
      span.setAttr('gen_ai.output.messages', 'OUTPUT-SECRET');
      span.end();
      await shutdownObservability();

      const sent = collector.bodies.join('\n');
      expect(sent).toContain(GEN_AI.USAGE_INPUT_TOKENS);
      expect(sent).toContain('sess-otlp');
      for (const leak of [
        'PROMPT-SECRET',
        'OUTPUT-SECRET',
        'PATH-SECRET',
        'gen_ai.input.messages',
        'gen_ai.output.messages',
      ]) {
        expect(sent).not.toContain(leak);
      }
    } finally {
      collector.close();
    }
  });

  it('is never set up with no endpoint and no debug flag', async () => {
    const home = tmpHome();
    const file = await initObservability({ debug: false, dorkHome: home, version: '1.0.0' });
    expect(file).toBeUndefined();
    expect(isTracingEnabled()).toBe(false);
    expect(fs.existsSync(path.join(home, 'traces'))).toBe(false);
  });

  it('keeps every GEN_AI name on the allowlist, and no content name', () => {
    for (const key of Object.values(GEN_AI)) expect(ALLOWED_ATTRIBUTE_KEYS.has(key)).toBe(true);
    for (const key of [
      'gen_ai.input.messages',
      'gen_ai.output.messages',
      'gen_ai.system_instructions',
      'gen_ai.tool.call.arguments',
      'gen_ai.tool.call.result',
      'gen_ai.prompt',
      'gen_ai.completion',
    ]) {
      expect(ALLOWED_ATTRIBUTE_KEYS.has(key)).toBe(false);
    }
  });
});
