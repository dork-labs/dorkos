/**
 * The model id telemetry may send (DOR-5655): a known public model keeps its
 * version, anything else is `other`, and the wire pattern accepts exactly
 * those two kinds of value.
 */
import { describe, expect, it } from 'vitest';

import {
  TELEMETRY_MODEL_ID_PATTERN,
  telemetryModelId,
  telemetryModelShapeFamily,
} from '../telemetry-model-id.js';
import { telemetryModelFamily } from '../telemetry-turn-usage.js';

describe('telemetryModelId', () => {
  it.each([
    ['claude-opus-5-5[1m]', 'claude-opus-5-5'],
    ['Claude-Opus-5-5', 'claude-opus-5-5'],
    ['claude-opus-5-5-20261001', 'claude-opus-5-5'],
    ['claude-sonnet-5-5-20261001', 'claude-sonnet-5-5'],
    ['claude-haiku-5-5-20261001', 'claude-haiku-5-5'],
    ['claude-fable-5-1-20261001', 'claude-fable-5-1'],
    ['anthropic/claude-sonnet-5-5', 'claude-sonnet-5-5'],
    ['gpt-5', 'gpt-5'],
    ['gpt-4.1-mini', 'gpt-4.1-mini'],
    ['openai/gpt-4o', 'gpt-4o'],
    ['gpt-4o-2024-08-06', 'gpt-4o'],
    ['o3-mini', 'o3-mini'],
    ['google/gemini-2.5-flash-lite', 'gemini-2.5-flash-lite'],
  ])('keeps the known model %s as %s', (raw, kept) => {
    expect(telemetryModelId(raw)).toBe(kept);
  });

  it.each([
    'gpt-4o-acme-legal',
    'ft:gpt-4o:org:name',
    'llama-3-70b-mycorp',
    '/models/x.gguf',
    'anthropic/openai/gpt-5',
    'claude-opus-5-5\nsecret',
    `claude-opus-5-5${'x'.repeat(64)}`,
    'claude-opus-5-5[context window]',
  ])('sends %j as other, with none of its text', (raw) => {
    expect(telemetryModelId(raw)).toBe('other');
  });

  it('gives every kept id a family, the same one the turn record names', () => {
    for (const raw of ['claude-opus-5-5[1m]', 'claude-fable-5-1', 'gpt-5', 'gemini-2-pro']) {
      const id = telemetryModelId(raw);
      expect(telemetryModelShapeFamily(id)).toBe(telemetryModelFamily(raw));
    }
  });
});

describe('TELEMETRY_MODEL_ID_PATTERN', () => {
  it('accepts exactly the kept ids and other', () => {
    expect(TELEMETRY_MODEL_ID_PATTERN.test('claude-opus-5-5')).toBe(true);
    expect(TELEMETRY_MODEL_ID_PATTERN.test('other')).toBe(true);
    for (const value of ['claude-opus-5-5[1m]', 'gpt-4o-acme-legal', 'other\n', 'Other', '']) {
      expect(TELEMETRY_MODEL_ID_PATTERN.test(value)).toBe(false);
    }
  });
});
