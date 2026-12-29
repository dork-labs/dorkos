/**
 * What a capability about spaces answers while the spaces experiment is off (`http.spaceGate`):
 * nothing but the official space, whichever way the call names it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { spaceGateRefusal, type SpaceAccess, type SpaceCall } from '../spaces-enabled.js';

const LINK = 'https://community.example.test';
const official: SpaceAccess = {
  reachable: (ref) => ref === 'official',
  isOfficialLink: (url) => url === LINK,
  origin: () => LINK,
};
const noOfficial: SpaceAccess = { ...official, reachable: () => false, origin: () => null };
const call = (over: Partial<SpaceCall> = {}): SpaceCall => ({
  method: 'POST',
  refs: ['official', 'official'],
  url: LINK,
  ...over,
});

let home: string;
beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-space-gate-')));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const spaces = (enabled: boolean) =>
  configManager.set('spaces', { ...configManager.get('spaces'), enabled });

describe('with spaces off', () => {
  beforeEach(() => spaces(false));

  it.each([
    ['ref', call()],
    ['ref', call({ method: 'HEAD' })],
    ['official-link', call({ refs: [undefined] })],
    ['official-only', call({ method: 'GET' })],
    ['official-only', call({ method: 'PUT', refs: [undefined], url: undefined })],
  ] as const)('%s lets the official space’s call through: %j', (gate, about) => {
    expect(spaceGateRefusal(gate, about, () => official)).toBeUndefined();
    expect(spaceGateRefusal(gate, about, () => noOfficial)?.code).toBe('spaces_disabled');
  });

  it.each([
    ['ref', call({ refs: ['northwind', 'northwind'] })],
    ['ref', call({ refs: ['official', 'northwind'] })],
    ['ref', call({ refs: ['northwind', 'official'] })],
    ['ref', call({ refs: [undefined] })],
    ['ref', call({ refs: [['official']] })],
    ['ref', call({ refs: [] })],
    ['official-link', call({ url: 'https://northwind.example.test' })],
    ['official-link', call({ url: undefined })],
    ['official-link', call({ url: [LINK] })],
    ['official-only', call({ method: 'HEAD' })],
  ] as const)('%s refuses any other: %j', (gate, about) => {
    expect(spaceGateRefusal(gate, about, () => official)).toMatchObject({
      status: 404,
      code: 'spaces_disabled',
    });
  });
});

it('asks nothing while spaces are on', () => {
  spaces(true);
  for (const gate of ['ref', 'official-link', 'official-only'] as const) {
    const about = call({ method: 'HEAD', refs: ['northwind'], url: undefined });
    expect(spaceGateRefusal(gate, about, () => noOfficial)).toBeUndefined();
  }
});
