import assert from 'node:assert/strict';
import childProcess, { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { initConfigManager } from '../../../../../core/config-manager.js';
import { resolveOpenCodeBinaryPath } from '../../../providers/check-dependencies.js';
import {
  provisionOpenCode,
  resolveOpenCodeProvisionDir,
  resolveProvisionedOpenCodePackageJsonPath,
  resolveProvisionedOpenCodePath,
} from '../../../providers/provision.js';
import {
  OFFLINE_PROXY_ENV,
  OPENCODE_PIN,
  pinnedOpenCodeEnvironment,
  sha256Of,
  withUnchangedBinary,
} from '../../pinned-opencode.js';

type Architecture = 'arm64' | 'x64';
const execute = promisify(execFile);
const wrapper = 'opencode-ai';
// The wrapper runs the vendor's postinstall, so check its archive before npm can execute it.
const wrapperIntegrity =
  'sha512-wDRcUlMDibaLzecIGvVGUA9naghXVqzCWcUE7N3qagpGiLSUlU4VbixI+bpsErwJp+AAuSO2lhSr/XxJl7XbrQ==';

/** Record the npm shim independently of the native file selected by the product resolver. */
export async function inspectManagedInstall(arch: Architecture) {
  const shim = join(resolveOpenCodeProvisionDir(), 'node_modules', '.bin', 'opencode.cmd');
  assert.ok((await stat(shim)).isFile(), 'Missing installed npm shim');
  const manifest = resolveProvisionedOpenCodePackageJsonPath();
  const installed = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(installed.name, wrapper);
  assert.equal(installed.version, OPENCODE_PIN.version);
  assert.ok(['bin/opencode.exe', './bin/opencode.exe'].includes(installed.bin?.opencode));

  const target = join(dirname(manifest), 'bin', 'opencode.exe');
  assert.equal(resolveProvisionedOpenCodePath(), target);
  assert.equal(await resolveOpenCodeBinaryPath(), target);
  const sha256 = sha256Of(target);
  const pin = OPENCODE_PIN.windowsLayout.find((row) => row.arch === arch && row.sha256 === sha256);
  assert.ok(pin, 'The selected executable does not match a pinned Windows build');
  const name = `opencode-${pin.key}`;
  assert.equal(installed.optionalDependencies?.[name], OPENCODE_PIN.version);
  const file = await open(target, 'r');
  try {
    const dos = Buffer.alloc(64);
    assert.equal((await file.read(dos, 0, dos.length, 0)).bytesRead, dos.length);
    assert.equal(dos.readUInt16LE(0), 0x5a4d);
    const pe = Buffer.alloc(6);
    assert.equal((await file.read(pe, 0, pe.length, dos.readUInt32LE(60))).bytesRead, pe.length);
    assert.equal(pe.readUInt32LE(0), 0x4550);
    const machine = pe.readUInt16LE(4);
    assert.equal(machine, arch === 'x64' ? 0x8664 : 0xaa64);
    return { name, sha256, machine, shim: 'opencode.cmd', resolvedExecutable: 'opencode.exe' };
  } finally {
    await file.close();
  }
}

/**
 * Launch the identified PE once in the isolated installer home. A clean
 * version response proves executable selection, not a managed sidecar's lifetime.
 */
export function verifyManagedVersion(target: string, sha256: string, home: string) {
  return withUnchangedBinary(target, sha256, async () => {
    const result = childProcess.spawnSync(target, ['--version'], {
      cwd: home,
      env: pinnedOpenCodeEnvironment({
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, 'roaming'),
        LOCALAPPDATA: join(home, 'local'),
        TEMP: home,
        TMP: home,
        DO_NOT_TRACK: '1',
        ...OFFLINE_PROXY_ENV,
      }),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 1024,
    });
    assert.ok(!result.error && result.signal === null && result.status === 0);
    const version = result.stdout.replace(/\r?\n$/, '');
    assert.ok(version === OPENCODE_PIN.version);
    return { argument: '--version', version, exitCode: result.status };
  });
}

type ArchivePins = Record<string, string>;

/** Require each cached npm archive to match its independently reviewed integrity. */
export async function verifyArchives(home: string, archives: ArchivePins) {
  for (const [name, expected] of Object.entries(archives)) {
    const hash = createHash('sha512');
    const archive = join(home, `${name}-${OPENCODE_PIN.version}.tgz`);
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    assert.equal(`sha512-${hash.digest('base64')}`, expected, `Unexpected archive for ${name}`);
  }
}

// Invoked in an empty profile by the opted-in Windows stock job. No ordinary test calls main.
async function main() {
  const [source, pins] = process.argv.slice(2);
  const arch = process.arch;
  const home = process.cwd();
  assert.ok(process.platform === 'win32' && (arch === 'arm64' || arch === 'x64'));
  assert.ok(source && pins);
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.equal(process.env.HOME, home);
  assert.equal(process.env.USERPROFILE, home);
  assert.equal(process.env.DORK_HOME, join(home, '.dork'));
  const identity = { source, arch, node: process.version, version: OPENCODE_PIN.version };
  let stage = 'pins';
  const record = (result: object) =>
    writeFile('result.json', JSON.stringify({ ...identity, ...result }), { flag: 'wx' });
  try {
    const locked = JSON.parse(pins) as ArchivePins;
    const archives: ArchivePins = { [wrapper]: wrapperIntegrity };
    for (const pin of OPENCODE_PIN.windowsLayout) {
      if (pin.arch !== arch) continue;
      const name = `opencode-${pin.key}`;
      const integrity = locked[`${name}@${OPENCODE_PIN.version}`];
      assert.ok(integrity);
      assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      archives[name] = integrity;
    }

    const npm = join(dirname(process.execPath), 'node_modules', 'npm');
    const { version: npmVersion } = JSON.parse(await readFile(join(npm, 'package.json'), 'utf8'));
    assert.match(npmVersion, /^\d+\.\d+\.\d+$/);
    const specs = Object.keys(archives).map((name) => `${name}@${OPENCODE_PIN.version}`);
    const runNpm = (...args: string[]) =>
      execute(
        process.execPath,
        [join(npm, 'bin', 'npm-cli.js'), ...args, '--ignore-scripts', ...specs],
        { timeout: 90_000, windowsHide: true }
      );

    // HOME survives the provisioner's environment projection. npm reads this private
    // configuration even when the install uses a separate, initially empty --prefix.
    stage = 'cache';
    await writeFile(
      '.npmrc',
      [
        'registry=https://registry.npmjs.org/',
        'cache=${USERPROFILE}/npm-cache',
        'offline=true',
        'audit=false',
        'update-notifier=false',
        '',
      ].join('\n'),
      { flag: 'wx' }
    );
    await runNpm('cache', 'add', '--offline=false');
    Object.assign(process.env, OFFLINE_PROXY_ENV);
    stage = 'verify-cache';
    await runNpm('pack', '--offline', '--silent');
    await verifyArchives(home, archives);

    stage = 'install';
    initConfigManager(join(home, '.dork'));
    const result = await provisionOpenCode();
    assert.ok(result.ok && result.binaryPath === resolveProvisionedOpenCodePath());
    stage = 'identify';
    const selected = await inspectManagedInstall(arch);
    stage = 'version';
    const launch = await verifyManagedVersion(result.binaryPath, selected.sha256, home);
    await record({ status: 'passed', npmVersion, archives, selected, launch });
  } catch {
    // npm and configuration diagnostics can include machine paths. Retain only the failed phase.
    await record({ status: 'failed', stage });
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
