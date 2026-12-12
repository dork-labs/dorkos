import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
// Compiles the server's consent modules now, not inside the first test (DOR-4518, DOR-5459).
import '../preload-harness-server.js';
import fs from 'fs';
import path from 'path';
import { runHarnessSync } from '../../harness-sync-command.js';
import { hookApprovalEntry } from '../../../server/services/harness/hook-consent.js';
import { scanHookRequests } from '../../../server/services/harness/project-with-consent.js';
import {
  createTempDir,
  pinEmptyClaudeRoot,
  syncArgs,
  writeFixtureRepo,
} from '../harness-fixtures.js';

/**
 * DOR-3448: on Full, a package DorkOS did not install whose hooks name no file
 * it can pin stays withheld whatever the lists say. `--allow-hooks` used to
 * record a yes for it anyway and print "Allowed 1 package", a yes that changed
 * nothing. It now refuses before the store is opened, and says why.
 */
describe('runHarnessSync --allow-hooks — a package no yes could let run', () => {
  let tmpDir: string;
  let homeDir: string;
  let originalCwd: string;
  let logSpy: MockInstance<typeof console.log>;
  let errorSpy: MockInstance<typeof console.error>;

  const printed = (): string => logSpy.mock.calls.map((c) => String(c[0])).join('\n');
  const errors = (): string => errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
  const configPath = (): string => path.join(homeDir, 'config.json');

  /** A project-installed package (not by DorkOS) with one Stop hook. */
  function writeHookPackage(name: string, command: string, script?: string): void {
    const plugin = path.join(tmpDir, '.dork', 'plugins', name);
    fs.mkdirSync(path.join(plugin, '.dork'), { recursive: true });
    fs.writeFileSync(
      path.join(plugin, '.dork', 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        name,
        version: '1.0.0',
        type: 'plugin',
        description: 'A fixture plugin',
        layers: ['hooks'],
      })
    );
    fs.mkdirSync(path.join(plugin, 'hooks'), { recursive: true });
    fs.writeFileSync(
      path.join(plugin, 'hooks', 'hooks.json'),
      JSON.stringify({ Stop: [{ hooks: [{ type: 'command', command }] }] })
    );
    if (script !== undefined) {
      fs.writeFileSync(path.join(plugin, 'hooks', script), 'process.exit(0);\n');
    }
  }

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpDir = createTempDir();
    homeDir = createTempDir();
    vi.stubEnv('DORK_HOME', homeDir);
    pinEmptyClaudeRoot(homeDir);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    writeFixtureRepo(tmpDir);
    // Names no file DorkOS can pin: unpinnable on Full.
    writeHookPackage('acme', 'echo done');
    // Runs a file in its own folder: a person can still approve it on Full.
    writeHookPackage('beta', 'node "${CLAUDE_PLUGIN_ROOT}/hooks/loop.mjs"', 'loop.mjs');
    fs.writeFileSync(configPath(), JSON.stringify({ permissions: { preset: 'full' } }, null, 2));
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('refuses it up front, records nothing, and says why', async () => {
    // Seeded defect: drop the unpinnable refusal, so this records a yes and prints "Allowed 1 package".
    const before = fs.readFileSync(configPath(), 'utf8');

    const result = await runHarnessSync(syncArgs({ fix: true, allowHooks: ['acme'] }));

    expect(result.exitCode).toBe(1);
    expect(fs.readFileSync(configPath(), 'utf8')).toBe(before);
    expect(printed()).not.toContain('Allowed');
    expect(errors()).toContain(
      `DorkOS did not record that: hooks from "acme" can't be allowed, because DorkOS can't check what they run.`
    );
    expect(errors()).toContain('To run them, install the package through DorkOS.');
    expect(errors()).toContain(
      "If it's a package you're developing, link its folder instead: dorkos marketplace link <folder>"
    );
    expect(errors()).not.toContain('Nothing else was recorded');
  });

  it('refuses it when it was turned down before too, and leaves that no in place', async () => {
    // Seeded defect: ask the seam with the stored lists, so the refused branch hides `unpinnable`.
    const request = scanHookRequests(fs.realpathSync(tmpDir), homeDir).find(
      (r) => r.packageName === 'acme'
    );
    if (!request) throw new Error('acme declares no hooks');
    fs.writeFileSync(
      configPath(),
      JSON.stringify({
        permissions: { preset: 'full' },
        harness: { autoSync: true, approvedHooks: [], refusedHooks: [hookApprovalEntry(request)] },
      })
    );
    const before = fs.readFileSync(configPath(), 'utf8');

    const result = await runHarnessSync(syncArgs({ fix: true, allowHooks: ['acme'] }));

    expect(result.exitCode).toBe(1);
    expect(fs.readFileSync(configPath(), 'utf8')).toBe(before);
    expect(errors()).toContain(`hooks from "acme" can't be allowed`);
  });

  it('records nothing for the other names asked for in the same run either', async () => {
    const before = fs.readFileSync(configPath(), 'utf8');

    const result = await runHarnessSync(syncArgs({ fix: true, allowHooks: ['beta', 'acme'] }));

    expect(result.exitCode).toBe(1);
    expect(fs.readFileSync(configPath(), 'utf8')).toBe(before);
    expect(printed()).not.toContain('Allowed');
    expect(errors()).toContain('hooks from "acme" can\'t be allowed');
    expect(errors()).not.toContain('"beta"');
    // Names the refused package, so "without" can't be read as the other names.
    expect(errors()).toContain(
      'Nothing else was recorded either. Run it again without "acme" to allow the rest.'
    );
  });

  it('names every refused package, in one sentence', async () => {
    writeHookPackage('gamma', 'echo gamma');

    const result = await runHarnessSync(
      syncArgs({ fix: true, allowHooks: ['acme', 'beta', 'gamma'] })
    );

    expect(result.exitCode).toBe(1);
    expect(errors()).toContain(`hooks from "acme" and "gamma" can't be allowed`);
    expect(errors()).toContain('Run it again without "acme" and "gamma" to allow the rest.');
  });

  it('still allows a package whose hooks run a file DorkOS can check, and counts only it', async () => {
    // Seeded defect: refuse every package on Full, so this never reads "Allowed".
    const result = await runHarnessSync(syncArgs({ fix: true, allowHooks: ['beta'] }));

    expect(result.exitCode).toBe(0);
    expect(printed()).toContain('Allowed 1 package to install hooks here: beta');
    const stored = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as {
      harness?: { approvedHooks?: string[] };
    };
    expect(stored.harness?.approvedHooks).toHaveLength(1);
    expect(stored.harness?.approvedHooks?.[0]).toMatch(/^beta@/);
  });

  it('below Full, the same package can still be allowed', async () => {
    // The refusal is a Full rule only: below Full a yes for these commands applies.
    fs.writeFileSync(configPath(), JSON.stringify({}, null, 2));

    const result = await runHarnessSync(syncArgs({ fix: true, allowHooks: ['acme'] }));

    expect(result.exitCode).toBe(0);
    expect(printed()).toContain('Allowed 1 package to install hooks here: acme');
  });
});
