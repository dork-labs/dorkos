/**
 * `agent_turn_completed`'s fixed tables and record builder (DOR-5004): a raw
 * model id or tool name never shapes the value, and the record carries only
 * buckets, flags and fixed kinds.
 */
import { describe, expect, it } from 'vitest';

import { bucketCost, bucketTokens } from '../telemetry-buckets.js';
import {
  AgentTurnCompletedProperties,
  TELEMETRY_RUNTIMES,
  buildTurnUsageRecord,
  telemetryModelFamily,
  telemetryToolKind,
} from '../telemetry-product-events.js';

describe('token and cost buckets', () => {
  it('puts each edge in the right bucket, and junk in the smallest', () => {
    expect([0, 1, 1_000, 1_001, 50_000, 200_001, 1_000_001].map(bucketTokens)).toEqual([
      '0',
      '1-1k',
      '1-1k',
      '1k-10k',
      '10k-50k',
      '200k-1m',
      '1m+',
    ]);
    expect([-5, Number.NaN].map(bucketTokens)).toEqual(['0', '0']);
    expect([0, 0.004, 0.01, 0.24, 2, 10, Infinity].map(bucketCost)).toEqual([
      '0',
      '<0.01',
      '0.01-0.10',
      '0.10-0.50',
      '2-10',
      '10+',
      '10+',
    ]);
    expect([-1, Number.NaN].map(bucketCost)).toEqual(['0', '0']);
  });
});

describe('model family table', () => {
  it('names the family, never the id', () => {
    expect(
      [
        'claude-opus-4-5',
        'opus',
        'anthropic/claude-sonnet-4',
        'claude-haiku-4-5-20251001',
        'gpt-5.1-codex',
        'openai/o3',
        'google/gemini-2.5-pro',
        'qwen3:8b',
        'my-opusculum-model',
      ].map(telemetryModelFamily)
    ).toEqual([
      'claude-opus',
      'claude-opus',
      'claude-sonnet',
      'claude-haiku',
      'gpt',
      'gpt',
      'gemini',
      'other',
      'other',
    ]);
  });
});

describe('tool kind table', () => {
  it("maps each runtime's built-in tools by exact name", () => {
    const kinds = (runtime: string, names: string[]) =>
      names.map((name) => telemetryToolKind(runtime, name, false));
    expect(kinds('claude-code', ['Read', 'Edit', 'Bash', 'WebFetch', 'Grep', 'Task'])).toEqual([
      'read',
      'edit',
      'shell',
      'web',
      'search',
      'agent',
    ]);
    expect(kinds('codex', ['Shell', 'ApplyPatch', 'WebSearch'])).toEqual(['shell', 'edit', 'web']);
    expect(kinds('opencode', ['bash', 'read', 'webfetch', 'task'])).toEqual([
      'shell',
      'read',
      'web',
      'agent',
    ]);
    expect(kinds('doe', ['read', 'search', 'web_fetch'])).toEqual(['read', 'search', 'web']);
  });

  it('gives a made-up tool and a made-up MCP tool the fixed value, whatever the name says', () => {
    expect(telemetryToolKind('claude-code', 'delete_everything_from_alice', false)).toBe('other');
    expect(telemetryToolKind('claude-code', 'mcp__some_server__send_email_to_bob', false)).toBe(
      'mcp'
    );
    expect(telemetryToolKind('claude-code', 'constructor', false)).toBe('other');
    expect(telemetryToolKind('constructor', 'Read', false)).toBe('other');
  });

  it('maps an MCP server named like a built-in to mcp, never read or shell', () => {
    expect(telemetryToolKind('claude-code', 'mcp__read__x', false)).toBe('mcp');
    expect(telemetryToolKind('claude-code', 'mcp__Bash__y', false)).toBe('mcp');
    expect(telemetryToolKind('codex', 'mcp__Read__Read', false)).toBe('mcp');
  });

  it("never lends one runtime's built-in to another runtime's tool of the same name", () => {
    // An OpenCode MCP server `web` with a tool `fetch` arrives as `web_fetch`.
    expect(telemetryToolKind('opencode', 'web_fetch', false)).toBe('other');
    expect(telemetryToolKind('codex', 'Read', false)).toBe('other');
  });

  it('calls a tool dorkos only when the runtime says it is one', () => {
    expect(telemetryToolKind('claude-code', 'mcp__dorkos__post_to_room', true)).toBe('dorkos');
    expect(telemetryToolKind('doe', 'post_to_room', true)).toBe('dorkos');
  });
});

describe('buildTurnUsageRecord', () => {
  const harvest = {
    runtime: 'claude-code',
    ending: 'completed' as const,
    durationMs: 12_000,
    cacheUsed: true,
    toolCalls: 4,
    toolKinds: ['shell', 'read', 'shell', 'mcp'] as const,
  };

  it('buckets every number and lists each kind once, in table order', () => {
    const record = buildTurnUsageRecord({
      ...harvest,
      inputTokens: 42_000,
      outputTokens: 900,
      costUsd: 0.05,
      model: 'claude-sonnet-4-5',
    });
    expect(record).toEqual({
      runtime: 'claude-code',
      ending: 'completed',
      duration: '5-30s',
      turnTokensIn: '10k-50k',
      turnTokensOut: '1-1k',
      cacheUsed: true,
      cost: '0.01-0.10',
      modelFamily: 'claude-sonnet',
      toolCalls: '2-5',
      toolKinds: ['read', 'shell', 'mcp'],
    });
    expect(AgentTurnCompletedProperties.safeParse(record).success).toBe(true);
  });

  it('leaves out what the runtime did not report, and skips a runtime off the list', () => {
    const record = buildTurnUsageRecord({ ...harvest, runtime: 'codex' });
    expect(Object.keys(record ?? {}).sort()).toEqual(
      ['cacheUsed', 'duration', 'ending', 'runtime', 'toolCalls', 'toolKinds'].sort()
    );
    expect(buildTurnUsageRecord({ ...harvest, runtime: 'test-mode' })).toBeNull();
  });

  it('names the same runtimes as every other usage event', () => {
    expect(AgentTurnCompletedProperties.shape.runtime.options).toEqual([...TELEMETRY_RUNTIMES]);
  });
});
