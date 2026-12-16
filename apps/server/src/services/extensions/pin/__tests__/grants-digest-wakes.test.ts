/**
 * `grantsDigestOf` and waking chats (spec `one-wake-and-watchers` §7.3, P23):
 * `wakes` joins the digest only when `allow.wakes` is true, and a tool's entry
 * gains `registersWatches` only when it is true, so every copy with neither
 * keeps exactly the digest it had, and one that adds either loses path trust.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ExtensionRecord } from '@dorkos/extension-api';
import { approvalSetHash } from '@dorkos/shared/extension-approval-schemas';
import { grantsDigestOf } from '../extension-path-trust.js';

type Manifest = ExtensionRecord['manifest'];

const TOOL = {
  name: 'watch_thing',
  title: 'Watch a thing',
  description: 'Wakes this chat when the thing changes.',
  tier: 'act',
  inputSchema: { type: 'object', properties: { thing: { type: 'string' } } },
  approvalDisplayFields: ['thing'],
  timeoutSeconds: 60,
};

/** A copy that runs separately, with these `allow` lists and this tool. */
const manifest = (allow: object, tool: object = TOOL): Manifest =>
  ({
    id: 'pr-pal',
    name: 'PR Pal',
    version: '1.0.0',
    serverCapabilities: { serverEntry: './server.ts', runtime: 'subprocess', allow },
    tools: [tool],
  }) as unknown as Manifest;

describe('grantsDigestOf and wakes', () => {
  // Purpose: a copy with neither grant hashes the very object it hashed before wakes existed.
  it('keeps the digest of a copy that declares neither', () => {
    const before = {
      runtime: 'subprocess',
      net: [],
      run: [],
      agents: false,
      secrets: [],
      serverEntry: './server.ts',
      dataProxy: null,
      tools: [['watch_thing', 'act']],
    };
    const expected = `sha256:${createHash('sha256').update(JSON.stringify(before)).digest('hex')}`;
    expect(grantsDigestOf(manifest({ net: [] }))).toBe(expected);
    // A `false` says nothing new either.
    expect(grantsDigestOf(manifest({ net: [], wakes: false }))).toBe(expected);
    expect(grantsDigestOf(manifest({ net: [] }, { ...TOOL, registersWatches: false }))).toBe(
      expected
    );
  });

  // Purpose: adding either grant is a change of reach, so a path-trust copy waits for a person.
  it('changes when allow.wakes or registersWatches turns on', () => {
    const plain = grantsDigestOf(manifest({ net: [] }));
    const wakes = grantsDigestOf(manifest({ net: [], wakes: true }));
    const watch = grantsDigestOf(manifest({ net: [] }, { ...TOOL, registersWatches: true }));
    expect(wakes).not.toBe(plain);
    expect(watch).not.toBe(plain);
    expect(watch).not.toBe(wakes);
  });
});

describe('the Allow-all hash and wakes', () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const member = (extra: object = {}) => ({
    id: 'pr-pal',
    version: '1.0.0',
    expectedDigest: 'sha256:x',
    permissions: { runtime: 'subprocess' as const, net: [], run: [], agents: false, ...extra },
  });

  // Purpose: a set binds the wake grants it showed, and a set without them hashes as before.
  it('binds wakes and watch tools only when present', async () => {
    const before = sha(
      JSON.stringify({
        runtime: 'subprocess',
        net: [],
        run: [],
        agents: false,
        apps: [],
        appAccess: [],
        appOpens: [],
        slots: [],
      })
    );
    expect(await approvalSetHash([member()], sha)).toBe(sha(`pr-pal:1.0.0:sha256:x:${before}`));
    const plain = await approvalSetHash([member()], sha);
    expect(await approvalSetHash([member({ wakes: true })], sha)).not.toBe(plain);
    expect(await approvalSetHash([member({ watchTools: ['watch_thing'] })], sha)).not.toBe(plain);
  });
});
