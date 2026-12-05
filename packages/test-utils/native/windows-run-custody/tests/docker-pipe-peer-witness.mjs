/** Native Windows witness with two synthetic children and no Docker daemon. */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkedBytes } from '../../../src/run-custody/windows/artifact-files.mjs';
import {
  WINDOWS_CUSTODY_TARGETS,
  windowsCustodySha256,
} from '../../../src/run-custody/windows/build-inputs.mjs';
import {
  compileWindowsCustodyConsole,
  discoverWindowsCustodyToolchain,
} from '../../../src/run-custody/windows/build.mjs';

const artifact = 'docker-pipe-peer-witness.exe';
const sources = [
  'owner-pipe.c',
  'owner-attempt.c',
  'guardian-io.c',
  'suspended-target.c',
  'owned-job.c',
  'tests/docker-pipe-peer-witness.c',
];
const inputs = [
  ...sources,
  'owner-pipe.h',
  'owner-attempt.h',
  'guardian-io.h',
  'suspended-target.h',
  'owned-job.h',
  'docker-pipe-peer.h',
];

// The checked synthetic peer is the only source of request bytes. The Node HTTP
// parser gets a new inherited duplex, with no network listener or client config.
async function observeHttp(file, args, options) {
  const child = spawn(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe', 'overlapped'] });
  let failure = false;
  child.once('error', () => {
    failure = true;
  });
  const close = new Promise((resolve) => child.once('close', resolve));
  let count = 0;
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    if (stdout.length + chunk.length > 128) failure = true;
    stdout = (stdout + chunk).slice(0, 128);
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(0, 128);
  });
  const lane = child.stdio[3];
  lane.on('error', () => {
    failure = true;
  });
  const server = createServer((req, res) => {
    if (
      ++count !== 1 ||
      req.method !== 'HEAD' ||
      req.url !== '/_ping' ||
      req.headers.host !== 'docker'
    ) {
      failure = true;
      res.destroy();
      return;
    }
    res.sendDate = false;
    res.setHeader('API-Version', '1.52');
    res.end();
  });
  server.emit('connection', lane);
  const code = await close;
  if (failure || code !== 0 || count !== 1)
    throw new Error('Private HTTP witness failed: ' + (stderr.trim() || 'incomplete exchange'));
  return { stdout, stderr };
}

/** Verify peer identity, independent cancellation and the private HTTP handoff. */
export async function runDockerPipePeerWitness() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Run the private pipe witness on the Windows x64 build host');
  const target = WINDOWS_CUSTODY_TARGETS.find((entry) => entry.architecture === 'x64');
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
  const owner = await discoverWindowsCustodyToolchain();
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'docker-peer-'));
  try {
    const sourceSha256 = {};
    await mkdir(join(scratch, 'tests'));
    for (const name of inputs) {
      const bytes = await checkedBytes(join(root, name), 16_384);
      sourceSha256[name] = windowsCustodySha256(bytes);
      await writeFile(join(scratch, name), bytes, { flag: 'wx' });
    }
    const { compiler } = await compileWindowsCustodyConsole(
      owner,
      target,
      scratch,
      sources,
      artifact
    );
    for (const name of inputs) {
      for (const dir of [scratch, root]) {
        if (
          windowsCustodySha256(await checkedBytes(join(dir, name), 16_384)) !== sourceSha256[name]
        )
          throw new Error('Private pipe witness inputs changed during the build');
      }
    }
    const file = join(scratch, artifact);
    const artifactSha256 = windowsCustodySha256(await checkedBytes(file, 8 * 1024 * 1024));
    async function observe(args, expected) {
      const current = await checkedBytes(file, 8 * 1024 * 1024);
      if (windowsCustodySha256(current) !== artifactSha256)
        throw new Error('The private pipe witness executable changed');
      const execute = args[0] === '--http' ? observeHttp : promisify(execFile);
      const { stdout, stderr } = await execute(file, [randomBytes(16).toString('hex'), ...args], {
        cwd: scratch,
        env: { SystemRoot: owner.env.SYSTEMROOT },
        windowsHide: true,
        timeout: 45_000,
        maxBuffer: 4096,
      });
      if (stdout.trim() !== expected || stderr)
        throw new Error('Unexpected private pipe witness result');
      return stdout.trim();
    }
    return {
      artifact,
      artifactSha256,
      sourceSha256,
      compiler,
      architecture: target.architecture,
      result: await observe([], 'exact-peer-only'),
      cancellation: await observe(['--cancel'], 'selected-cancelled-control-completed'),
      http: await observe(['--http'], 'private-http-completed'),
    };
  } finally {
    await rm(scratch, { recursive: true });
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw new Error('The private pipe witness takes no arguments');
  process.stdout.write(JSON.stringify(await runDockerPipePeerWitness()) + '\n');
}
