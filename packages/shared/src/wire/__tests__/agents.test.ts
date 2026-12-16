/**
 * `agents.sync` with facts, and remove (spec `space-computer-contract` §5.5,
 * W11): each shape round-trips through JSON, the put is an allow list a
 * receiver holds strictly (every never-field refused, and the home's own
 * folders), and the caps refuse rather than cut. Under `agents.sync.launch`
 * (PR2) the answer names a known runtime or none, and only then.
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeSchema } from '../../mesh-schemas.js';
import { AGENT_COMPUTER_FEATURES, REMOTE_COMPUTER_MIN_FEATURES } from '../features.js';
import { HomeToAgentComputerFrameSchema } from '../reads.js';
import {
  AGENTS_SYNC_IDENTITY_FILES,
  AGENTS_SYNC_LAUNCH_RUNTIMES,
  AGENTS_SYNC_NEVER_FIELDS,
  AgentsSyncFactsAnswerSchema,
  AgentsSyncLaunchSchema,
  AgentsSyncFactsPutSchema,
  AgentsSyncRemoveAnswerSchema,
  AgentsSyncRemoveSchema,
  encodeAgentsSyncFrame,
  parseAgentsSyncAnswer,
  type AgentsSyncFactsPut,
} from '../agents.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
/** A package's content hash, in the install record's `sha256:<hex>` form. */
const HASH = `sha256:${'b'.repeat(64)}`;

const PUT: AgentsSyncFactsPut = {
  op: 'agents.sync',
  agentId: AGENT,
  factsVersion: 1,
  authorId: 'author-1',
  manifest: {
    id: AGENT,
    name: 'scout',
    displayName: 'Scout',
    description: 'Finds things.',
    runtime: 'claude-code',
    model: 'opus',
    effort: 'high',
    persona: 'Kind and brief.',
    personaEnabled: true,
  },
  files: [{ name: 'SOUL.md', text: 'Kind.' }],
  packages: [{ name: 'notes', version: '1.2.0', contentHash: HASH, commit: 'c'.repeat(40) }],
};

const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

describe('agents.sync shapes', () => {
  it('round-trips the put, the remove and both answers', () => {
    expect(AgentsSyncFactsPutSchema.parse(roundTrip(PUT))).toEqual(PUT);
    const remove = { op: 'agents.sync', agentId: AGENT, remove: true };
    expect(AgentsSyncRemoveSchema.parse(roundTrip(remove))).toEqual(remove);
    const answer = { agentId: AGENT, homePath: '/d/home', deskPath: '/d/desk' };
    expect(AgentsSyncFactsAnswerSchema.parse(roundTrip(answer))).toEqual(answer);
    expect(AgentsSyncRemoveAnswerSchema.parse(roundTrip({ agentId: AGENT }))).toEqual({
      agentId: AGENT,
    });
  });

  it.each(AGENTS_SYNC_NEVER_FIELDS)('refuses %s in the manifest and on the put', (field) => {
    const inManifest = { ...PUT, manifest: { ...PUT.manifest, [field]: 'x' } };
    expect(AgentsSyncFactsPutSchema.safeParse(inManifest).success).toBe(false);
    expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, [field]: 'x' }).success).toBe(false);
    // And the frame the computer decodes is refused whole, never read past the field.
    const frame = { type: 'request', id: 'r1', request: inManifest };
    expect(HomeToAgentComputerFrameSchema.safeParse(frame).success).toBe(false);
    expect(encodeAgentsSyncFrame('r1', inManifest as AgentsSyncFactsPut)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('refuses a facts version below 1 or past the safe integers, and a manifest for another agent', () => {
    for (const factsVersion of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, factsVersion }).success).toBe(false);
    }
    const other = { ...PUT, manifest: { ...PUT.manifest, id: '01KJXYKJYW4N8QGQ5W4GB6YA02' } };
    expect(AgentsSyncFactsPutSchema.safeParse(other).success).toBe(false);
  });

  it('caps the author id and a package to its pinned version and commit', () => {
    expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, authorId: 'a'.repeat(129) }).success).toBe(
      false
    );
    expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, authorId: null }).success).toBe(true);
    for (const pkg of [
      { name: 'notes', version: '^1.2.0', contentHash: HASH },
      { name: 'notes', version: '1.2.0', contentHash: HASH, commit: 'latest' },
      { name: 'notes', version: '1.2.0', contentHash: HASH, commit: 'main' },
    ]) {
      expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, packages: [pkg] }).success).toBe(false);
    }
  });

  it('names a package by its files’ fingerprint, never by a commit alone', () => {
    const commitOnly = { name: 'notes', version: '1.2.0', commit: 'a'.repeat(40) };
    for (const pkg of [
      { name: 'notes', version: '1.2.0' },
      commitOnly,
      { ...commitOnly, contentHash: 'a'.repeat(40) },
      { ...commitOnly, contentHash: 'b'.repeat(64) },
      { ...commitOnly, integrity: 'a'.repeat(40) },
      { name: 'notes', version: '1.2.0', contentHash: HASH, integrity: 'a'.repeat(40) },
    ]) {
      expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, packages: [pkg] }).success).toBe(false);
    }
    const noPin = { name: 'notes', version: '1.2.0', contentHash: HASH };
    expect(AgentsSyncFactsPutSchema.safeParse({ ...PUT, packages: [noPin] }).success).toBe(true);
  });

  it('takes only the identity files the home sends, by name', () => {
    expect(AGENTS_SYNC_IDENTITY_FILES).toEqual(['SOUL.md', 'NOPE.md']);
    for (const name of ['NOTES.md', 'soul.txt', 'CLAUDE.md']) {
      const put = { ...PUT, files: [{ name, text: 'x' }] };
      expect(AgentsSyncFactsPutSchema.safeParse(put).success).toBe(false);
    }
    const both = {
      ...PUT,
      files: [
        { name: 'SOUL.md', text: 'a' },
        { name: 'NOPE.md', text: 'b' },
      ],
    };
    expect(AgentsSyncFactsPutSchema.safeParse(both).success).toBe(true);
  });

  it('refuses an answer path over 1,024 characters and one for another agent', () => {
    const long = { agentId: AGENT, homePath: `/${'a'.repeat(1_024)}`, deskPath: '/d' };
    expect(AgentsSyncFactsAnswerSchema.safeParse(long).success).toBe(false);
    const other = { agentId: '01KJXYKJYW4N8QGQ5W4GB6YA02', homePath: '/h', deskPath: '/d' };
    expect(parseAgentsSyncAnswer(PUT, other, [])).toBeNull();
    expect(parseAgentsSyncAnswer(PUT, { ...other, agentId: AGENT }, [])).toEqual({
      ...other,
      agentId: AGENT,
    });
  });
});

describe('agents.sync.launch', () => {
  const ANSWER = { agentId: AGENT, homePath: '/d/home', deskPath: '/d/desk' };
  const LAUNCH = ['agents.sync', 'agents.sync.facts', 'agents.sync.launch'];

  it('is an optional feature: a computer without it is still ready for turns', () => {
    expect(AGENT_COMPUTER_FEATURES).toContain('agents.sync.launch');
    expect(REMOTE_COMPUTER_MIN_FEATURES as readonly string[]).not.toContain('agents.sync.launch');
  });

  it('keeps its runtime list fixed: a new runtime is a new feature name', () => {
    expect(
      AGENTS_SYNC_LAUNCH_RUNTIMES,
      'Adding a runtime means a new feature name (for example agents.sync.launch.2), never an edit to this list, because an older home in the support window refuses an unknown value.'
    ).toEqual(['claude-code', 'codex', 'opencode', 'doe']);
  });

  it('names only runtimes an agent’s manifest can name', () => {
    for (const runtime of AGENTS_SYNC_LAUNCH_RUNTIMES) {
      expect(AgentRuntimeSchema.safeParse(runtime).success, runtime).toBe(true);
    }
  });

  it('names only a known runtime, or null for none', () => {
    for (const runtime of AGENTS_SYNC_LAUNCH_RUNTIMES) {
      expect(AgentsSyncLaunchSchema.safeParse({ runtime }).success).toBe(true);
    }
    expect(AgentsSyncLaunchSchema.parse({ runtime: null })).toEqual({ runtime: null });
    for (const runtime of ['cursor', 'test', 'Claude-Code', '', undefined]) {
      expect(AgentsSyncLaunchSchema.safeParse({ runtime }).success).toBe(false);
    }
    // Runtime only: a model or effort is a later field of its own.
    expect(AgentsSyncLaunchSchema.safeParse({ runtime: 'codex', model: 'o5' }).success).toBe(false);
  });

  it('carries launch on a put’s answer exactly when the feature was agreed', () => {
    const withLaunch = { ...ANSWER, launch: { runtime: 'codex' } };
    expect(parseAgentsSyncAnswer(PUT, roundTrip(withLaunch), LAUNCH)).toEqual(withLaunch);
    expect(parseAgentsSyncAnswer(PUT, { ...ANSWER, launch: { runtime: null } }, LAUNCH)).toEqual({
      ...ANSWER,
      launch: { runtime: null },
    });
    // Agreed, the field is not optional; not agreed, it is refused.
    expect(parseAgentsSyncAnswer(PUT, ANSWER, LAUNCH)).toBeNull();
    expect(parseAgentsSyncAnswer(PUT, withLaunch, LAUNCH.slice(0, 2))).toBeNull();
    const unknown = { ...ANSWER, launch: { runtime: 'gemini' } };
    expect(parseAgentsSyncAnswer(PUT, unknown, LAUNCH)).toBeNull();
    // A remove's answer never carries it.
    const remove = { op: 'agents.sync', agentId: AGENT, remove: true } as const;
    const removed = { agentId: AGENT, launch: { runtime: null } };
    expect(parseAgentsSyncAnswer(remove, removed, LAUNCH)).toBeNull();
  });

  it('says too large, before anything is sent, for a put past its caps', () => {
    const files = (['SOUL.md', 'NOPE.md'] as const).map((name) => ({
      name,
      text: 'x'.repeat(60_000),
    }));
    const big = { ...PUT, files, manifest: { ...PUT.manifest, description: 'y'.repeat(16_001) } };
    expect(encodeAgentsSyncFrame('r1', big)).toEqual({ ok: false, reason: 'too_large' });
    const fits = encodeAgentsSyncFrame('r1', PUT);
    expect(fits.ok && HomeToAgentComputerFrameSchema.safeParse(JSON.parse(fits.text)).success).toBe(
      true
    );
  });
});
