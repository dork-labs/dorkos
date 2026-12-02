/**
 * The agent id fold (DOR-5604): a ULID passes, anything else becomes a ULID with
 * a zero time part, salted by the install, and only the fold writes localNames.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { seedAgentFace } from '../agent-face.js';
import { foldAgentId, foldManifestIdentity, installAgentIdFold } from '../agent-id-fold.js';
import { createHash } from 'node:crypto';
import { AGENT_ID_PATTERN } from '../dork-ref.js';
import { AgentManifestFileSchema } from '../mesh-schemas.js';

const ULID = '01JQXYZSHPPEDAGENTXXXXXXXX';
const file = (over: Record<string, unknown>) => ({
  id: 'support-bot',
  name: 'support-bot',
  runtime: 'claude-code',
  registeredAt: '2026-12-01T00:00:00.000Z',
  registeredBy: 'a-person',
  ...over,
});

/** A fold salted like the server's (`apps/server/src/lib/identity/agent-id-fold.ts` is the real one). */
function foldOn(install: string): (id: string) => string {
  return (id) =>
    '0000000000' +
    [...createHash('sha256').update(`${install}\u0000${id}`).digest().subarray(0, 16)]
      .map((byte) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[byte % 32])
      .join('');
}
const configureAgentIdFold = (install: string) => installAgentIdFold(foldOn(install));

afterEach(() => installAgentIdFold(undefined));

describe('foldAgentId', () => {
  it('passes a ULID through, folded or not', () => {
    expect(foldAgentId(ULID)).toBe(ULID);
    configureAgentIdFold('install-a');
    expect(foldAgentId(ULID)).toBe(ULID);
  });

  it('folds nothing before the install id is known, so a non-ULID file fails to read', () => {
    expect(foldAgentId('support-bot')).toBeNull();
    expect(AgentManifestFileSchema.safeParse(file({})).success).toBe(false);
  });

  it('folds a non-ULID id through the installed fold, the same every time', () => {
    configureAgentIdFold('install-a');
    const folded = foldAgentId('support-bot')!;
    expect(folded).toMatch(AGENT_ID_PATTERN);
    expect(foldAgentId('support-bot')).toBe(folded);
    expect(foldAgentId('support-bot-2')).not.toBe(folded);
  });
});

describe('a manifest read from a file', () => {
  it('folds a non-ULID id, keeps the old one as a local name and the face it had', () => {
    configureAgentIdFold('install-a');
    const read = AgentManifestFileSchema.parse(file({}));
    expect(read.id).toBe(foldAgentId('support-bot'));
    expect(read.localNames).toEqual(['support-bot']);
    expect({ color: read.color, icon: read.icon }).toEqual(seedAgentFace('support-bot'));
    expect(AgentManifestFileSchema.parse(file({ icon: '🦊' })).icon).toBe('🦊');
  });

  it('reads the written-back file the same way', () => {
    configureAgentIdFold('install-a');
    const read = AgentManifestFileSchema.parse(file({}));
    expect(AgentManifestFileSchema.parse(JSON.parse(JSON.stringify(read)))).toEqual(read);
  });

  it('drops localNames the fold did not write (A2)', () => {
    configureAgentIdFold('install-a');
    expect(
      foldManifestIdentity(file({ id: ULID, localNames: ['someone-else'] }))
    ).not.toHaveProperty('localNames');
    expect(
      (foldManifestIdentity(file({ localNames: ['someone-else'] })) as { localNames: string[] })
        .localNames
    ).toEqual(['support-bot']);
  });

  it('folds an old id no reference could carry, and records no local name for it', () => {
    configureAgentIdFold('install-a');
    const read = AgentManifestFileSchema.parse(file({ id: '../not/a name' }));
    expect(read.id).toMatch(AGENT_ID_PATTERN);
    expect(read.localNames).toBeUndefined();
  });
});
