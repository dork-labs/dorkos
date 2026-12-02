/**
 * What a Claude Code launch bills, read from its settings (DOR-3248): nothing
 * picks an account on its own unless a launch there is proved to bill its plan.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchBillsOwnPlan } from '../launch/launch-billing.js';

describe('whether a launch bills its account’s own plan', () => {
  function folder(settings?: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'own-plan-'));
    if (settings !== undefined) writeFileSync(join(dir, 'settings.json'), settings);
    return dir;
  }

  it.each([
    ['no settings', undefined],
    ['settings that name no key or route', JSON.stringify({ model: 'opus', env: { TZ: 'UTC' } })],
  ])('is proved with %s', (_, settings) => {
    expect(launchBillsOwnPlan({ root: folder(settings) })).toBe(true);
  });

  it.each([
    ['an API key', { env: { ANTHROPIC_API_KEY: 'edge-test-only' } }],
    ['a gateway token', { env: { ANTHROPIC_AUTH_TOKEN: 'edge-test-only' } }],
    ['a key helper', { apiKeyHelper: '/bin/echo edge-test-only' }],
    ['another endpoint', { env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } }],
    ['another provider', { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }],
  ])('is not proved when the account folder’s settings set %s', (_, settings) => {
    expect(launchBillsOwnPlan({ root: folder(JSON.stringify(settings)) })).toBe(false);
  });

  it('is not proved when the settings cannot be read', () => {
    expect(launchBillsOwnPlan({ root: folder('{ not json') })).toBe(false);
  });

  it('is not proved when the working folder’s settings set a key', () => {
    const cwd = folder();
    mkdirSync(join(cwd, '.claude'));
    writeFileSync(
      join(cwd, '.claude', 'settings.local.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'edge-test-only' } })
    );
    expect(launchBillsOwnPlan({ root: folder(), cwd })).toBe(false);
    expect(launchBillsOwnPlan({ cwd })).toBe(false);
  });
});
