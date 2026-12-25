/**
 * @vitest-environment node
 *
 * How an agent computer reads its home's `agents.sync` (spec
 * `space-computer-contract` §5.5, W11): a put only with `agents.sync.facts`
 * agreed, a remove under `agents.sync`, every other one refused with
 * `needs_update` while the connection stays, and a put naming any field the
 * allow list does not name refused whole. Each is handed over saying whether
 * both sides named `agents.sync.launch` (PR2).
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { AGENTS_SYNC_NEVER_FIELDS } from '@dorkos/shared/wire/agents';
import { HubFeatureLink } from '../hub-features.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';

const PUT = {
  op: 'agents.sync',
  agentId: AGENT,
  factsVersion: 1,
  authorId: null,
  manifest: { id: AGENT, name: 'scout', runtime: 'claude-code' },
  files: [],
  packages: [],
};

/** A link whose home agreed `home`, as its first sealed frame said. */
function linkAgreeing(home: readonly string[]): HubFeatureLink {
  const link = new HubFeatureLink(
    [...SESSION_RELAY_FEATURES, 'agents.sync', 'agents.sync.facts'],
    'agent-computer'
  );
  expect(link.read(JSON.stringify({ type: 'features', features: home })).kind).toBe('handled');
  return link;
}

const request = (body: unknown) => JSON.stringify({ type: 'request', id: 'r1', request: body });

describe('HubFeatureLink and agents.sync', () => {
  it('hands a put to the copies only with the facts agreed', () => {
    const read = linkAgreeing(['agents.sync', 'agents.sync.facts']).read(request(PUT));
    expect(read).toEqual({
      kind: 'agents',
      frame: { type: 'request', id: 'r1', request: PUT },
      launch: false,
      lease: false,
    });
  });

  it('says the answer carries the launch facts only when both named agents.sync.launch', () => {
    const named = [...SESSION_RELAY_FEATURES, 'agents.sync', 'agents.sync.facts'];
    const both = new HubFeatureLink([...named, 'agents.sync.launch'], 'agent-computer');
    both.read(JSON.stringify({ type: 'features', features: [...named, 'agents.sync.launch'] }));
    expect(both.read(request(PUT))).toMatchObject({ kind: 'agents', launch: true });
    // The home names it and this computer does not, or the other way round.
    const homeOnly = linkAgreeing(['agents.sync', 'agents.sync.facts', 'agents.sync.launch']);
    expect(homeOnly.read(request(PUT))).toMatchObject({ kind: 'agents', launch: false });
    const computerOnly = new HubFeatureLink([...named, 'agents.sync.launch'], 'agent-computer');
    computerOnly.read(JSON.stringify({ type: 'features', features: named }));
    expect(computerOnly.read(request(PUT))).toMatchObject({ kind: 'agents', launch: false });
  });

  it('refuses a put with facts the home did not agree, and keeps the connection', () => {
    const read = linkAgreeing(['agents.sync']).read(request(PUT));
    expect(read).toEqual({
      kind: 'reply',
      frame: {
        type: 'error',
        id: 'r1',
        ok: false,
        error: expect.objectContaining({
          status: 501,
          code: 'needs_update',
          feature: 'agents.sync.facts',
        }),
      },
    });
  });

  it('takes a remove under agents.sync alone', () => {
    const remove = { op: 'agents.sync', agentId: AGENT, remove: true };
    expect(linkAgreeing(['agents.sync']).read(request(remove)).kind).toBe('agents');
  });

  it('refuses every sync when agents.sync itself was not agreed', () => {
    const read = linkAgreeing(['computer.status']).read(request(PUT));
    expect(read).toMatchObject({
      kind: 'reply',
      frame: { error: { code: 'needs_update', feature: 'agents.sync' } },
    });
  });

  it('never keeps a put without facts, whose manifest is anything at all', () => {
    const { factsVersion: _version, authorId: _author, ...bare } = PUT;
    const withSecrets = { ...bare, manifest: { ...bare.manifest, permissions: { level: 'full' } } };
    const read = linkAgreeing(['agents.sync', 'agents.sync.facts']).read(request(withSecrets));
    expect(read).toMatchObject({
      kind: 'reply',
      frame: { error: { code: 'needs_update', feature: 'agents.sync.facts' } },
    });
  });

  it.each(AGENTS_SYNC_NEVER_FIELDS)('refuses a put naming %s whole, on receipt', (field) => {
    const link = linkAgreeing(['agents.sync', 'agents.sync.facts']);
    const put = { ...PUT, manifest: { ...PUT.manifest, [field]: 'x' } };
    expect(link.read(request(put))).toEqual({ kind: 'close' });
  });
});
