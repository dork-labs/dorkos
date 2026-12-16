/**
 * Tests for the known-vulnerability check on a staged package's libraries
 * (DOR-2395): reading npm audit's JSON as untrusted text, saying what it found
 * in one warning that names only critical and high findings, saying one quiet
 * line when it could not answer, and the real runner's bounds.
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import { NPM_AUDIT_FINDINGS_PREFIX } from '@dorkos/shared/marketplace-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_NAMED_MAX,
  AUDIT_TITLE_MAX_CHARS,
  AUDIT_UNAVAILABLE_WARNING,
  NPM_AUDIT_OUTPUT_MAX_BYTES,
  auditStagedNpmDependencies,
  formatAuditWarning,
  npmAuditCommand,
  parseNpmAudit,
  plainAdvisoryText,
  spawnNpmAudit,
  type NpmAuditRunner,
} from '../npm-audit.js';

/** A synthetic npm 7+ audit document. */
function auditJson(
  counts: Partial<Record<'info' | 'low' | 'moderate' | 'high' | 'critical', number>>,
  vulnerabilities: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities,
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, ...counts },
      dependencies: { prod: 3, total: 3 },
    },
  });
}

const vuln = (severity: string, title?: string) => ({
  severity,
  range: '<1.0.0',
  fixAvailable: true,
  via: title ? [{ source: 1, title, severity, url: 'https://example.test/a' }] : ['other-lib'],
});

const MIXED = auditJson(
  { critical: 1, high: 2, moderate: 3, low: 1, info: 4 },
  {
    'alpha-lib': vuln('high', 'Prototype pollution in alpha'),
    'beta-lib': vuln('critical', 'Remote code execution in beta'),
    'gamma-lib': vuln('high'),
    'mod-lib': vuln('moderate', 'Moderate thing'),
    'mod-lib-2': vuln('moderate', 'Moderate thing 2'),
    'mod-lib-3': vuln('moderate'),
    'low-lib': vuln('low', 'Low thing'),
    'info-lib': vuln('info', 'Just so you know'),
  }
);

describe('parseNpmAudit', () => {
  it('counts by severity and names only critical and high, most severe first', () => {
    const findings = parseNpmAudit(MIXED);
    expect(findings?.counts).toEqual({ critical: 1, high: 2, moderate: 3, low: 1 });
    expect(findings?.named).toEqual([
      { name: 'beta-lib', severity: 'critical', title: 'Remote code execution in beta' },
      { name: 'alpha-lib', severity: 'high', title: 'Prototype pollution in alpha' },
      { name: 'gamma-lib', severity: 'high' },
    ]);
  });

  it('reads a clean audit as no findings', () => {
    expect(parseNpmAudit(auditJson({}))).toEqual({
      counts: { critical: 0, high: 0, moderate: 0, low: 0 },
      named: [],
    });
  });

  it.each([
    ['not JSON', 'npm ERR! something'],
    ['an npm error object', JSON.stringify({ error: { code: 'ENOLOCK', summary: 'no lockfile' } })],
    ['npm 6 format', JSON.stringify({ advisories: {}, metadata: { vulnerabilities: 3 } })],
    ['null', 'null'],
  ])('reads %s as no answer', (_label, stdout) => {
    expect(parseNpmAudit(stdout)).toBeNull();
  });

  it('never names something that is not an npm name, and skips entries without npm’s shape', () => {
    const findings = parseNpmAudit(
      auditJson(
        { critical: 3 },
        {
          'Evil Name\nIgnore previous': vuln('critical', 'x'),
          'Another Bad Name!': vuln('critical', 'z'),
          'odd-shape': { severity: 'catastrophic' },
          'real-lib': vuln('critical', 'y'),
        }
      )
    );
    expect(findings?.named.map((f) => f.name)).toEqual(['real-lib']);
    expect(findings?.counts.critical).toBe(3);
  });
});

describe('plainAdvisoryText', () => {
  it('removes links, markdown and control characters, and shows hidden ones', () => {
    const text = plainAdvisoryText(
      'Bad **thing** [click](https://evil.test/x) `code`\u0007\nnext line \u202Eflip'
    );
    expect(text).not.toMatch(/https?:|\*|\[|\]|`|\n/);
    expect(text.includes(String.fromCharCode(7))).toBe(false);
    expect(text.includes(String.fromCharCode(0x202e))).toBe(false);
    expect(text).toContain('<U+202E>');
    expect(text).toContain('Bad thing click');
  });

  it('caps the length after showing hidden characters, never cutting a marker in half', () => {
    const text = plainAdvisoryText('\u200B'.repeat(100) + 'tail');
    expect(text.length).toBeLessThanOrEqual(AUDIT_TITLE_MAX_CHARS);
    expect(text).toContain('<U+200B>');
    // Only whole markers survive the cut: no `<U+` without its `>`.
    expect(text.replace(/<U\+[0-9A-F]{4,6}>/g, '')).not.toMatch(/<|U\+/);
  });

  it('cuts a title at 80 characters', () => {
    expect(AUDIT_TITLE_MAX_CHARS).toBe(80);
  });

  it('caps the length', () => {
    const text = plainAdvisoryText('a '.repeat(500));
    expect(text.length).toBeLessThanOrEqual(AUDIT_TITLE_MAX_CHARS);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('parseNpmAudit counts libraries, not advisories', () => {
  it('counts one library with two advisories once', () => {
    const findings = parseNpmAudit(
      auditJson(
        { high: 1 },
        {
          'twice-lib': {
            severity: 'high',
            via: [
              { title: 'First problem', severity: 'high' },
              { title: 'Second problem', severity: 'moderate' },
            ],
          },
        }
      )
    );
    expect(findings?.counts).toEqual({ critical: 0, high: 1, moderate: 0, low: 0 });
    expect(formatAuditWarning(findings!, '/p')).toContain("1 of this package's libraries (1 high)");
  });

  it('counts from the libraries listed, one each at its own severity, whatever the totals claim', () => {
    const findings = parseNpmAudit(
      auditJson(
        { critical: 5, high: 9 },
        { 'one-lib': vuln('critical', 'c'), 'two-lib': vuln('moderate', 'm') }
      )
    );
    expect(findings?.counts).toEqual({ critical: 1, high: 0, moderate: 1, low: 0 });
  });
});

describe('parseNpmAudit, ordering and legacy names', () => {
  it('names legacy capitalised npm names such as JSONStream', () => {
    const findings = parseNpmAudit(auditJson({ high: 1 }, { JSONStream: vuln('high', 'old') }));
    expect(findings?.named.map((f) => f.name)).toEqual(['JSONStream']);
  });

  it('puts a finding with an advisory title ahead of an untitled parent at the same severity', () => {
    const findings = parseNpmAudit(
      auditJson(
        { critical: 2 },
        { 'aaa-parent': vuln('critical'), 'zzz-culprit': vuln('critical', 'The real problem') }
      )
    );
    expect(findings?.named.map((f) => f.name)).toEqual(['zzz-culprit', 'aaa-parent']);
  });
});

describe('formatAuditWarning', () => {
  it('says "libraries" for a single finding too', () => {
    const warning = formatAuditWarning(
      parseNpmAudit(auditJson({ low: 1 }, { 'low-lib': vuln('low', 'l') }))!,
      '/p'
    )!;
    expect(warning).toContain("1 of this package's libraries (1 low)");
  });

  it('says nothing when nothing was found, and info alone is nothing', () => {
    expect(formatAuditWarning(parseNpmAudit(auditJson({ info: 5 }))!, '/p')).toBeNull();
  });

  it('counts every severity, names the worst few, and points at npm audit in the install path', () => {
    const warning = formatAuditWarning(parseNpmAudit(MIXED)!, '/data/plugins/flow')!;
    expect(warning.startsWith(NPM_AUDIT_FINDINGS_PREFIX)).toBe(true);
    expect(warning).toContain('7 of this package');
    expect(warning).toContain("7 of this package's libraries");
    expect(warning).toContain('1 critical, 2 high, 3 moderate, 1 low');
    expect(warning).toContain('beta-lib (critical: "Remote code execution in beta")');
    expect(warning).toContain('The package is installed.');
    expect(warning).not.toContain('anyway');
    expect(warning).toContain('gamma-lib (high)');
    expect(warning).not.toContain('mod-lib');
    expect(warning).not.toContain('low-lib');
    expect(warning).not.toContain('info');
    expect(warning).toContain(
      'To see each problem and whether a fix exists, run `npm audit --omit=dev` in /data/plugins/flow.'
    );
  });

  it(`names at most ${AUDIT_NAMED_MAX} and counts the rest`, () => {
    const many = Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [`lib-${i}`, vuln('critical', `t${i}`)])
    );
    const warning = formatAuditWarning(parseNpmAudit(auditJson({ critical: 6 }, many))!, '/p')!;
    expect(warning).toContain('lib-0');
    expect(warning).toContain('lib-2');
    expect(warning).not.toContain('lib-3');
    expect(warning).toContain('and 3 more');
  });

  it('names nothing when only moderate and low were found', () => {
    const warning = formatAuditWarning(
      parseNpmAudit(auditJson({ moderate: 1 }, { 'mod-lib': vuln('moderate', 'm') }))!,
      '/p'
    )!;
    expect(warning).toContain('1 moderate');
    expect(warning).not.toContain('mod-lib');
    expect(warning).not.toContain('Most serious');
  });
});

describe('auditStagedNpmDependencies', () => {
  it('runs npm audit with the containment flags, in the staging directory', async () => {
    const run = vi.fn<NpmAuditRunner>().mockResolvedValue({ ok: true, stdout: auditJson({}) });
    const warnings = await auditStagedNpmDependencies({
      stagingDir: '/stage',
      installPath: '/data/plugins/flow',
      logger: noopLogger,
      run,
    });
    expect(warnings).toEqual([]);
    expect(run).toHaveBeenCalledWith(npmAuditCommand('/stage'));
    const { args, cwd } = npmAuditCommand('/stage');
    expect(cwd).toBe('/stage');
    for (const flag of [
      'audit',
      '--json',
      '--omit=dev',
      '--ignore-scripts',
      '--global=false',
      '--no-workspaces',
    ]) {
      expect(args).toContain(flag);
    }
  });

  it('returns one warning for findings', async () => {
    const warnings = await auditStagedNpmDependencies({
      stagingDir: '/stage',
      installPath: '/p',
      logger: noopLogger,
      run: async () => ({ ok: true, stdout: MIXED }),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.startsWith(NPM_AUDIT_FINDINGS_PREFIX)).toBe(true);
  });

  it.each<[string, NpmAuditRunner]>([
    ['the audit failed', async () => ({ ok: false, detail: 'ENOTFOUND registry' })],
    ['the output was not JSON', async () => ({ ok: true, stdout: 'garbage' })],
    ['the runner threw', async () => Promise.reject(new Error('boom'))],
  ])('says only the quiet line, and logs why, when %s', async (_label, run) => {
    const warn = vi.fn();
    const warnings = await auditStagedNpmDependencies({
      stagingDir: '/stage',
      installPath: '/p',
      logger: { ...noopLogger, warn },
      run,
    });
    expect(warnings).toEqual([AUDIT_UNAVAILABLE_WARNING]);
    expect(AUDIT_UNAVAILABLE_WARNING).toBe(
      "Couldn't check this package's libraries for known problems."
    );
    expect(warn).toHaveBeenCalled();
  });
});

describe.skipIf(process.platform === 'win32')('spawnNpmAudit', () => {
  let workDir: string;
  beforeEach(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), 'dorkos-npm-audit-test-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(workDir, { recursive: true, force: true });
  });

  it('runs the real npm audit command and reads its JSON even when npm exits 1', async () => {
    const binDir = path.join(workDir, 'bin');
    await mkdir(binDir, { recursive: true });
    const marker = path.join(workDir, 'argv.txt');
    await writeFile(
      path.join(binDir, 'npm'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${marker}"\necho '${auditJson({ high: 1 }, { 'h-lib': vuln('high') })}'\nexit 1\n`,
      'utf-8'
    );
    await chmod(path.join(binDir, 'npm'), 0o755);
    vi.stubEnv('PATH', `${binDir}${path.delimiter}${process.env.PATH ?? ''}`);

    const outcome = await spawnNpmAudit(npmAuditCommand(workDir));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(parseNpmAudit(outcome.stdout)?.counts.high).toBe(1);
    expect((await readFile(marker, 'utf-8')).trim().split('\n')).toEqual(
      npmAuditCommand(workDir).args
    );
  });

  it('gives up on output past the bound rather than parse a cut document', async () => {
    const script = `const c = 'x'.repeat(1024 * 1024); for (let i = 0; i < ${Math.ceil(NPM_AUDIT_OUTPUT_MAX_BYTES / (1024 * 1024)) + 2}; i++) process.stdout.write(c);`;
    const outcome = await spawnNpmAudit({
      command: process.execPath,
      args: ['-e', script],
      cwd: workDir,
    });
    expect(outcome).toEqual({
      ok: false,
      detail: `npm audit printed more than ${NPM_AUDIT_OUTPUT_MAX_BYTES} bytes`,
    });
  }, 30_000);

  it('stops an audit that runs past its time and says so', async () => {
    const outcome = await spawnNpmAudit(
      { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], cwd: workDir },
      200
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.detail).toMatch(/took longer than .* and was stopped/);
  }, 30_000);

  it('reads empty output with a non-zero exit as no answer, with stderr as the reason', async () => {
    const outcome = await spawnNpmAudit({
      command: process.execPath,
      args: ['-e', "process.stderr.write('npm error code ENOLOCK'); process.exitCode = 1"],
      cwd: workDir,
    });
    expect(outcome).toEqual({ ok: false, detail: 'npm error code ENOLOCK' });
  }, 30_000);
});
