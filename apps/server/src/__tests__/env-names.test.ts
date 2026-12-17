/**
 * The `env-names.json` each image ships, and the guard that keeps it complete
 * (DOR-5718).
 *
 * The DorkOS image (`apps/server/env-names.json`, copied to `dist/` by the CLI
 * build) and the space image (`apps/space/env-names.json`, copied to `/app/`)
 * each carry the names of every environment variable they read, so a
 * deployment can check the variables it sets against them. A name the server
 * reads but the list leaves out would make that check refuse a real setting, so
 * the list must cover every read.
 *
 * - The files are file snapshots: regenerate them with
 *   `pnpm vitest run apps/server/src/__tests__/env-names.test.ts -u`. A stale
 *   file fails, and so does a missing one.
 * - A read of a name nothing declares fails: `process.env.NAME`,
 *   `process.env['NAME']`, and the same through an alias (`const env =
 *   process.env`, a `= process.env` default parameter, or destructuring).
 * - A read by a computed name must be listed with the name it resolves to.
 * - The lists are checked for rot: an entry whose read is gone fails too.
 *
 * Not seen: an env object handed to another function under a new name. The
 * runtime pass-through list (`runtime-environment-catalog.ts`) is declared whole
 * for that reason.
 *
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import {
  buildEnvNamesManifest,
  envSource,
  mergeEnvNames,
  renderEnvReference,
  type EnvNamesManifest,
} from '@dorkos/shared/env-declaration';
import { serverEnvSchema } from '../env.js';
import {
  serverEnvDocs,
  serverEnvPrefixes,
  serverPassedOnEnv,
  serverPlatformEnvDocs,
  serverPlatformEnvShape,
} from '../env-docs.js';
import { communityEnvSchema } from '../services/spaces/config.js';
import { decisionsEnvSchema } from '../services/spaces/decisions/settings.js';
import { communityEnvDocs, communityEnvPrefixes } from '../services/spaces/env/env-docs.js';
import {
  decisionsEnvDocs,
  decisionsPaidFlagDocs,
  decisionsPaidFlagShape,
} from '../services/spaces/decisions/env-docs.js';

const srcRoot = join(import.meta.dirname, '..');
const spacesRoot = join(srcRoot, 'services', 'spaces');
const serverListPath = join(srcRoot, '..', 'env-names.json');
const spaceListPath = join(srcRoot, '..', '..', 'space', 'env-names.json');
// The DorkOS image runs the dorkos command too: its own list (packages/cli's env-names
// test writes it) is merged into the server's.
const cliRoot = join(srcRoot, '..', '..', '..', 'packages', 'cli', 'src');
const cliListPath = join(cliRoot, '..', 'env-names.json');
const cliManifest = JSON.parse(readFileSync(cliListPath, 'utf8')) as EnvNamesManifest;

const serverManifest = mergeEnvNames(
  buildEnvNamesManifest(
    'server',
    [
      envSource(serverEnvSchema.shape, serverEnvDocs),
      envSource(serverPlatformEnvShape, serverPlatformEnvDocs),
      ...serverPassedOnEnv.map(({ shape, docs }) => envSource(shape, docs, { fillsGaps: true })),
    ],
    serverEnvPrefixes
  ),
  cliManifest
);

const spaceManifest = buildEnvNamesManifest(
  'space',
  [
    envSource(communityEnvSchema.shape, communityEnvDocs),
    envSource(decisionsEnvSchema.shape, decisionsEnvDocs),
    envSource(decisionsPaidFlagShape, decisionsPaidFlagDocs),
  ],
  communityEnvPrefixes
);

/** Reads by a computed name, by `file: expression`, and the declared name or prefix each is. */
const COMPUTED_READS: Record<string, string> = {
  'env.ts: RETIRED_AUTO_APPROVE_ENV_VAR':
    'a retired name, read only to warn that it does nothing now; never listed',
  'services/core/config/describe-experiments.ts: envName':
    "an experiment's envOverride; each one is a declared schema name",
  'services/communities/credentials.ts: communityCredentialEnvVar(community)':
    'the DORKOS_COMMUNITY_SECRET_ prefix',
  'services/runtimes/claude-code/sdk/sdk-utils.ts: CLAUDE_CLI_PATH_ENV': 'DORKOS_CLAUDE_CLI_PATH',
  'services/terminal/terminal-manager.ts: name':
    'TELEMETRY_DISABLE_ENV_VARS, each a declared schema name',
  'services/spaces/decisions/settings.ts: DECISIONS_PAID_FLAG': 'COMMUNITY_DECISIONS_PAID',
  '../../../packages/cli/src/cli.ts: name':
    "the named list passed on to the space setup tools, each in the CLI's env.ts or its passed-on list",
  '../../../packages/cli/src/lib/api-client.ts: SERVER_URL_ENV_VAR': 'DORKOS_API_URL',
  '../../../packages/cli/src/lib/api-client.ts: API_KEY_ENV_VAR': 'DORKOS_API_KEY',
  '../../../packages/cli/src/lib/startup-watchdog.ts: STARTUP_RETRY_ENV': 'DORKOS_STARTUP_RETRY_OF',
};

/** A name inside quotes, where Windows names such as `PROGRAMFILES(X86)` can appear. */
const NAME = '[A-Za-z_][A-Za-z0-9_()]*';

/** Every non-test TypeScript file under `dir`. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .filter((path) => !path.split(sep).includes('__tests__'))
    .map((path) => join(dir, path));
}

/** The env reads in `files`: names, and `file: expression` keys for computed ones. */
function envReads(files: string[]) {
  const names = new Set<string>();
  const computed = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const where = relative(srcRoot, file).split(sep).join('/');
    const objects = ['process\\.env'];
    // `const env = process.env` and `env: NodeJS.ProcessEnv = process.env` make an alias.
    for (const match of text.matchAll(/(\w+)\s*(?::\s*[\w.]+\s*)?=\s*process\.env\b(?!\s*[.[])/g)) {
      objects.push(match[1]!);
    }
    for (const match of text.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b(?!\s*[.[])/g)) {
      for (const part of match[1]!.split(',')) {
        const key = part.split(/[:=]/)[0]!.trim();
        if (key) names.add(key);
      }
    }
    for (const object of objects) {
      const at = object === 'process\\.env' ? '' : '\\b';
      // A plain assignment (`process.env.X = …`) hands a value on to code that runs later; it
      // is not a read, so it is skipped. The reader declares the name.
      for (const match of text.matchAll(
        new RegExp(`${at}${object}\\.([A-Z_][A-Z0-9_]*)\\b(?!\\s*=[^=])`, 'g')
      )) {
        names.add(match[1]!);
      }
      for (const match of text.matchAll(
        new RegExp(`${at}${object}\\[\\s*(['"])(${NAME})\\1\\s*\\]`, 'g')
      )) {
        names.add(match[2]!);
      }
      for (const match of text.matchAll(
        new RegExp(`${at}${object}\\[\\s*(?!['"])([^\\]]+?)\\s*\\]`, 'g')
      )) {
        computed.add(`${where}: ${match[1]}`);
      }
    }
  }
  return { names, computed };
}

const serverReads = envReads(
  sourceFiles(srcRoot).filter((file) => !file.startsWith(spacesRoot + sep))
);
const spaceReads = envReads(sourceFiles(spacesRoot));
const cliReads = envReads(sourceFiles(cliRoot));

/** The names `manifest` declares, by name or by prefix. */
const declares = (manifest: EnvNamesManifest) => (name: string) =>
  manifest.names.some((entry) => entry.name === name) ||
  manifest.prefixes.some((family) => name.startsWith(family.prefix));

describe('env-names.json', () => {
  it('the DorkOS image list matches the schemas', async () => {
    expect(existsSync(serverListPath), 'run this test with -u to write it').toBe(true);
    await expect(`${JSON.stringify(serverManifest, null, 2)}\n`).toMatchFileSnapshot(
      serverListPath
    );
  });

  it('the space image list matches the schemas', async () => {
    expect(existsSync(spaceListPath), 'run this test with -u to write it').toBe(true);
    await expect(`${JSON.stringify(spaceManifest, null, 2)}\n`).toMatchFileSnapshot(spaceListPath);
  });

  // The reference docs (DOR-5715): the same lists, written for a person.
  const regenerate = 'pnpm vitest run apps/server/src/__tests__/env-names.test.ts -u';
  it('the DorkOS reference doc matches the list', async () => {
    const path = join(srcRoot, '..', 'ENV.md');
    expect(existsSync(path), 'run this test with -u to write it').toBe(true);
    await expect(
      renderEnvReference(serverManifest, {
        title: 'the DorkOS image (the server and the dorkos command)',
        complete: true,
        source:
          'apps/server/src/env.ts, apps/server/src/env-docs.ts and packages/cli/env-names.json',
        regenerate,
      })
    ).toMatchFileSnapshot(path);
  });

  it('the space server reference doc matches the list', async () => {
    const path = join(srcRoot, '..', '..', 'space', 'ENV.md');
    expect(existsSync(path), 'run this test with -u to write it').toBe(true);
    await expect(
      renderEnvReference(spaceManifest, {
        title: 'the DorkOS Community server',
        complete: true,
        source:
          'apps/server/src/services/spaces/config.ts, services/spaces/env/env-docs.ts and services/spaces/decisions/env-docs.ts',
        regenerate,
      })
    ).toMatchFileSnapshot(path);
  });

  it('holds names, flags and descriptions, and never a default or a value', () => {
    for (const manifest of [serverManifest, spaceManifest]) {
      for (const entry of manifest.names) {
        expect(Object.keys(entry).sort()).toEqual(['description', 'name', 'required', 'secret']);
      }
      for (const family of manifest.prefixes) {
        expect(Object.keys(family).sort()).toEqual(['description', 'prefix', 'secret']);
      }
    }
    const fallback = 'do-not-ship-this-default-7f3a9c';
    const probe = buildEnvNamesManifest('probe', [
      envSource(
        { PROBE: z.string().default(fallback) },
        { PROBE: { description: 'A probe.', secret: true } }
      ),
    ]);
    expect(JSON.stringify(probe)).not.toContain(fallback);
    expect(probe.names[0]).toMatchObject({ required: false, secret: true });
  });

  it('marks a name the app cannot start without as required', () => {
    const required = spaceManifest.names.filter((n) => n.required).map((n) => n.name);
    expect(required).toContain('COMMUNITY_DATABASE_URL');
    expect(required).toContain('COMMUNITY_AUTH_SECRET');
    expect(serverManifest.names.find((n) => n.name === 'DORKOS_PORT')?.required).toBe(false);
  });

  it('marks the credentials passed on to agent runtimes as secret', () => {
    const secret = (name: string) => serverManifest.names.find((n) => n.name === name)?.secret;
    expect(secret('ANTHROPIC_API_KEY')).toBe(true);
    expect(secret('AWS_SECRET_ACCESS_KEY')).toBe(true);
    expect(secret('HTTPS_PROXY')).toBe(true);
    expect(secret('ANTHROPIC_MODEL')).toBe(false);
  });
});

describe('every env read is declared', () => {
  it('the DorkOS server reads no undeclared name', () => {
    const undeclared = [...serverReads.names].filter((name) => !declares(serverManifest)(name));
    expect(undeclared, 'declare it in env.ts or env-docs.ts').toEqual([]);
  });

  it('the dorkos command reads no undeclared name', () => {
    const undeclared = [...cliReads.names].filter((name) => !declares(cliManifest)(name));
    expect(undeclared, 'declare it in packages/cli/src/env.ts').toEqual([]);
  });

  it('the space server reads no undeclared name', () => {
    const undeclared = [...spaceReads.names].filter((name) => !declares(spaceManifest)(name));
    expect(undeclared, 'declare it in services/spaces/config.ts or env/env-docs.ts').toEqual([]);
  });

  it('every computed read is listed, and every listed one still exists', () => {
    const found = new Set([...serverReads.computed, ...spaceReads.computed, ...cliReads.computed]);
    expect([...found].filter((key) => !(key in COMPUTED_READS))).toEqual([]);
    expect(Object.keys(COMPUTED_READS).filter((key) => !found.has(key))).toEqual([]);
  });

  it('every platform name declared outside a schema is still read', () => {
    const stale = Object.keys(serverPlatformEnvShape).filter(
      (name) => !serverReads.names.has(name)
    );
    expect(stale).toEqual([]);
  });
});
