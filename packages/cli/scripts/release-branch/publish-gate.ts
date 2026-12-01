/**
 * Checks the Release Publish workflow's `prepare` and `publish` jobs run from
 * main's copy around the tarballs they hand to npm (DOR-4638): that the
 * release branch's tip has not moved, and that each tarball is the package
 * and version it claims to be. No person approves a publish (DOR-5123, ADR
 * 261118-135124 clause 6); the jobs `publish` needs decide.
 *
 * Usage (one check per call, every value from `env:`):
 *   node release-branch/publish-gate.ts tip <repo> <version> <expected-sha>
 *   node release-branch/publish-gate.ts tarball <file.tgz> <package-name> <version>
 *   node release-branch/publish-gate.ts integrity <file.tgz>   (prints npm's dist.integrity form)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runIfMain } from './entry.ts';
import { assertReleaseBranchName, assertReleaseBranchTip } from './rules.ts';

/** Require a packed tarball's own package.json to name exactly this package and version. */
export function assertTarballManifest(manifest: string, name: string, version: string): void {
  let value: unknown;
  try {
    value = JSON.parse(manifest);
  } catch {
    value = undefined;
  }
  if (!isRecord(value) || value.name !== name || value.version !== version)
    throw Error(`The tarball is not ${name}@${version}.`);
}

/** A tarball's integrity in npm's `dist.integrity` form (`sha512-<base64>`). */
export function tarballIntegrity(bytes: Uint8Array): string {
  return 'sha512-' + createHash('sha512').update(bytes).digest('base64');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function gh(path: string): unknown {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
}

function main(args: readonly string[]): void {
  const [check, ...rest] = args;
  const repo = rest[0] ?? '';
  if (check === 'integrity' && rest.length === 1) {
    console.log(tarballIntegrity(readFileSync(rest[0])));
    return;
  }
  if (check !== 'tarball' && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
    throw Error('The repository must be owner/name.');
  if (check === 'tip' && rest.length === 3) {
    const [, version, expected] = rest;
    const branch = `release/v${version}`;
    assertReleaseBranchName(branch, version);
    assertReleaseBranchTip(gh(`repos/${repo}/branches/${branch}`), branch, expected, expected);
    console.log(`${branch} is still at ${expected}.`);
  } else if (check === 'tarball' && rest.length === 3) {
    const [file, name, version] = rest;
    const manifest = execFileSync('tar', ['-xzOf', file, 'package/package.json'], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    assertTarballManifest(manifest, name, version);
    console.log(`${file} is ${name}@${version}.`);
  } else throw Error('Usage: publish-gate.ts tip|tarball|integrity <args>');
}

runIfMain(import.meta.url, () => main(process.argv.slice(2)));
