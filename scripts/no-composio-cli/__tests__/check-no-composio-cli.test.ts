import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  findCliInstructionLines,
  formatFinding,
  holdsComposioKey,
  isInstructionPath,
  scanForCredentials,
  scanRepoInstructions,
} from '../check-no-composio-cli.ts';

// The repo case runs `git ls-files` and reads every tracked agent doc: a few
// thousand files, well under a second warm. 15s leaves room for a cold CI checkout.
vi.setConfig({ testTimeout: 15_000 });

const repoRoot = path.resolve(import.meta.dirname, '../../..');

// Split so this file never holds the literal it refuses.
const CLI = ['compo', 'sio'].join('');
const FAKE_KEY = ['ak', 'madeUpTestValue0123456789'].join('_');

describe('check-no-composio-cli', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function tempRoot(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'no-composio-cli-'));
    temps.push(dir);
    return dir;
  }

  it('finds no agent doc in this repo that tells agents to use the CLI for Linear', () => {
    expect(scanRepoInstructions(repoRoot).map(formatFinding)).toEqual([]);
  });

  it("finds no Composio login in the repo's own agent folder", () => {
    expect(scanForCredentials(path.join(repoRoot, '.dork')).map(formatFinding)).toEqual([]);
  });

  it('flags each CLI instruction shape', () => {
    const flagged = [
      `Run \`${CLI} execute LINEAR_GET_LINEAR_ISSUE -d '{}'\`.`,
      `Sign in with ${CLI} login first.`,
      `Then \`${CLI}\` execute the slug.`,
      `${CLI.toUpperCase()} EXEC it.`,
      `Use ${CLI} tools execute or ${CLI} auth login.`,
      `${CLI} connected-accounts link linear`,
      `allowed-tools: Read, Bash(${CLI}:*), Bash(gh:*)`,
      'Pass --account dorkos on every call.',
      'or --account=personal for the operator.',
      'or --account "dorkos".',
    ];
    for (const line of flagged) expect(findCliInstructionLines(line), line).toEqual([1]);
  });

  it('leaves docs that forbid the CLI, or name the hosted connection, alone', () => {
    const clean = [
      // The exact wording this change puts in AGENTS.md and the triage command.
      `Never through a shared \`${CLI}\` command-line login: it skips that guard and its audit.`,
      `Never a shared \`${CLI}\` command-line login (DOR-5645): it skips DorkOS's guard and audit.`,
      'Any usage charges go to your own Composio account.',
      `work with the \`${CLI}\` CLI signed in`,
      'Pass --account artblocks-test here.',
      // The /flow config keeps the CLI transport until its DorkOS transport lands
      // (DOR-5645); then this line moves to the flagged table above.
      '    "transport": "cli",',
    ];
    for (const line of clean) expect(findCliInstructionLines(line), line).toEqual([]);
  });

  it('reads only agent-facing docs, and never itself', () => {
    expect(isInstructionPath('AGENTS.md')).toBe(true);
    expect(isInstructionPath('apps/site/CLAUDE.md')).toBe(true);
    expect(isInstructionPath('.codex/config.md')).toBe(true);
    expect(isInstructionPath('.claude/commands/feedback/triage.md')).toBe(true);
    expect(isInstructionPath('.agents/skills/x/SKILL.md')).toBe(true);
    expect(isInstructionPath('contributing/flow-engine.md')).toBe(true);
    expect(isInstructionPath('apps/server/src/services/connectors/providers/composio.ts')).toBe(
      false
    );
    expect(isInstructionPath('scripts/no-composio-cli/check-no-composio-cli.ts')).toBe(false);
  });

  it('flags a key with a real value, and not a placeholder', () => {
    expect(holdsComposioKey(`COMPOSIO_API_KEY=${FAKE_KEY}`)).toBe(true);
    expect(holdsComposioKey(`{ "api_key": "${FAKE_KEY}" }`)).toBe(true);
    expect(holdsComposioKey('COMPOSIO_API_KEY=$COMPOSIO_API_KEY')).toBe(false);
    expect(holdsComposioKey('COMPOSIO_API_KEY=<your key>')).toBe(false);
    expect(holdsComposioKey('COMPOSIO_API_KEY=')).toBe(false);
    expect(holdsComposioKey('COMPOSIO_API_KEY=placeholder_value_here')).toBe(false);
  });

  it('finds a login folder and a key file in an agent root, by path only', () => {
    const root = tempRoot();
    mkdirSync(path.join(root, 'agent-a', '.composio'), { recursive: true });
    mkdirSync(path.join(root, 'agent-b'), { recursive: true });
    writeFileSync(path.join(root, 'agent-b', '.env'), `COMPOSIO_API_KEY=${FAKE_KEY}\n`);
    mkdirSync(path.join(root, 'agent-c', 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(
      path.join(root, 'agent-c', 'node_modules', 'pkg', '.env'),
      `COMPOSIO_API_KEY=${FAKE_KEY}\n`
    );
    writeFileSync(path.join(root, 'agent-c', 'notes.md'), 'Linear goes through the connection.\n');
    // A hand-made link to a login elsewhere hands the agent that login.
    const elsewhere = tempRoot();
    mkdirSync(path.join(root, 'agent-d'), { recursive: true });
    symlinkSync(elsewhere, path.join(root, 'agent-d', '.composio'));

    const lines = scanForCredentials(root).map(formatFinding).sort();
    expect(lines).toEqual([
      `${path.join('agent-a', '.composio')}  composio-login-folder`,
      `${path.join('agent-b', '.env')}  composio-key`,
      `${path.join('agent-d', '.composio')}  composio-login-folder`,
    ]);
    expect(lines.join('\n')).not.toContain(FAKE_KEY);
  });

  it('is clean on an agent root with no login', () => {
    const root = tempRoot();
    mkdirSync(path.join(root, 'agent-a', '.claude'), { recursive: true });
    writeFileSync(path.join(root, 'agent-a', '.claude', 'settings.json'), '{}\n');
    expect(scanForCredentials(root)).toEqual([]);
  });
});
