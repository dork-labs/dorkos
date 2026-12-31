import { createHash, randomBytes } from 'crypto';
import { createReadStream, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { MINIMUM_DARWIN_VERSION } from './refresh-dmg-update-info';
import {
  createFakeLoginShell,
  findPackagedApp,
  launchApp,
  listeningEndpoints,
  probeHealth,
  processTree,
  quitApp,
  type LaunchedApp,
} from './smoke-packaged';
import { assertDataKept, plantData } from './update-proof/kept-data';
import {
  allowUpdateChecks,
  fetchOlderRelease,
  pointAtFeed,
  readUpdaterLog,
  run,
  serveFeed,
  turnTelemetryOff,
  waitFor,
  waitUntilStaged,
} from './update-proof/shared';

/**
 * Proves a released DorkOS can update itself to the build just packaged.
 *
 * The newest published release older than this build starts, finds this build on
 * a local update feed, downloads it, hands it to Squirrel and installs it on
 * quit. The bundle on disk must then be this build, and it must start on the
 * data the release left, with nothing lost (`update-proof/kept-data.ts`). The
 * feed is a plain local one, so finding the release on GitHub and partial
 * downloads are not covered. `update-proof/windows.ts` is the Windows half.
 *
 * Squirrel only installs an update signed by the same identity as the running
 * app, and only our release workflow holds that identity. So both apps are
 * re-signed here with one throwaway certificate. What this does NOT prove is
 * the real Developer ID signature; `desktop-release.yml` checks that.
 *
 * CI only: it makes a keychain, trusts a certificate, and runs the app on the
 * runner's own home folder, because Squirrel's installer runs under launchd and
 * never sees a relocated one. It refuses to start anywhere else.
 */

/** How long Squirrel has to swap the bundle once the app has quit. */
const INSTALL_BUDGET_MS = 3 * 60_000;

/** How long the updated app has to answer `/api/health`. */
const READY_BUDGET_MS = 3 * 60_000;

/** electron-updater writes this once Squirrel holds the update, ready to install on quit. */
const STAGED_LINE = 'nativeUpdater.update-downloaded';

/** Read one value from a bundle's `Info.plist`. */
function plistValue(bundle: string, key: string, plist = 'Contents/Info.plist'): string {
  return run('plutil', ['-extract', key, 'raw', '-o', '-', path.join(bundle, plist)]);
}

/** The version of Electron inside an app bundle. */
function electronVersion(appPath: string): string {
  return plistValue(
    appPath,
    'CFBundleVersion',
    'Contents/Frameworks/Electron Framework.framework/Resources/Info.plist'
  );
}

/** Download the newest release older than `version` and unpack its app into `dir`. */
function installOlderRelease(version: string, dir: string): string {
  const { file } = fetchOlderRelease(version, '-arm64-mac.zip', dir);
  const unpacked = path.join(dir, 'installed');
  mkdirSync(unpacked);
  run('ditto', ['-x', '-k', file, unpacked]);
  return path.join(unpacked, 'DorkOS.app');
}

/**
 * Make a code-signing certificate that lives only on this runner.
 *
 * @param dir - Scratch folder for the key, certificate and keychain.
 * @returns The certificate's SHA-1, which `codesign` takes as an identity.
 */
function createThrowawayIdentity(dir: string): string {
  const file = (name: string): string => path.join(dir, name);
  const password = randomBytes(16).toString('hex');
  writeFileSync(
    file('cert.cnf'),
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = ext',
      'prompt = no',
      '[dn]',
      'CN = DorkOS update smoke',
      '[ext]',
      'basicConstraints = critical,CA:false',
      'keyUsage = critical,digitalSignature',
      'extendedKeyUsage = critical,codeSigning',
      '',
    ].join('\n')
  );
  const openssl = '/usr/bin/openssl';
  run(openssl, [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
    ...['-config', file('cert.cnf'), '-keyout', file('key.pem'), '-out', file('cert.pem')],
  ]);
  run(openssl, [
    ...['pkcs12', '-export', '-inkey', file('key.pem'), '-in', file('cert.pem')],
    ...['-out', file('identity.p12'), '-passout', `pass:${password}`],
  ]);

  const keychain = file('smoke.keychain-db');
  run('security', ['create-keychain', '-p', password, keychain]);
  run('security', ['set-keychain-settings', keychain]);
  run('security', ['unlock-keychain', '-p', password, keychain]);
  run('security', [
    ...['import', file('identity.p12'), '-k', keychain, '-P', password],
    ...['-T', '/usr/bin/codesign'],
  ]);
  run('security', [
    ...['set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:'],
    ...['-s', '-k', password, keychain],
  ]);
  const existing = run('security', ['list-keychains', '-d', 'user'])
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  run('security', ['list-keychains', '-d', 'user', '-s', keychain, ...existing]);
  run('sudo', [
    ...['security', 'add-trusted-cert', '-d', '-r', 'trustRoot', '-p', 'codeSign'],
    ...['-k', '/Library/Keychains/System.keychain', file('cert.pem')],
  ]);
  // `-sha1` said out loud: newer macOS defaults to SHA-256, which codesign does not take.
  const fingerprint = run(openssl, [
    ...['x509', '-in', file('cert.pem'), '-noout', '-fingerprint', '-sha1'],
  ]);
  return fingerprint.split('=')[1]!.replaceAll(':', '');
}

/**
 * Re-sign an app with the throwaway identity.
 *
 * No hardened runtime: it turns on library validation, which wants every binary
 * in the bundle signed by one Apple team, and a throwaway certificate has none.
 */
function resign(appPath: string, identity: string): void {
  run('xattr', ['-cr', appPath]);
  run('codesign', ['--force', '--deep', '--sign', identity, appPath]);
  run('codesign', ['--verify', '--deep', '--strict', appPath]);
}

/** Zip an app and describe it in `latest-mac.yml`, as a release does. */
async function publishToFeed(appPath: string, version: string, dir: string): Promise<void> {
  const name = `DorkOS-${version}-arm64-mac.zip`;
  const zip = path.join(dir, name);
  run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zip]);
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(zip)) hash.update(chunk as Buffer);
  const sha512 = hash.digest('base64');
  writeFileSync(
    path.join(dir, 'latest-mac.yml'),
    [
      `version: ${version}`,
      'files:',
      `  - url: ${name}`,
      `    sha512: ${sha512}`,
      `    size: ${statSync(zip).size}`,
      `path: ${name}`,
      `sha512: ${sha512}`,
      `minimumSystemVersion: ${MINIMUM_DARWIN_VERSION}`,
      `releaseDate: '${new Date().toISOString()}'`,
      '',
    ].join('\n')
  );
}

/** Wait until the app's server answers `/api/health`. */
async function waitForServer(app: LaunchedApp): Promise<void> {
  await waitFor(
    'its server answered',
    READY_BUDGET_MS,
    async () => {
      for (const endpoint of listeningEndpoints(processTree(app.pid))) {
        if (await probeHealth(endpoint)) return true;
      }
      return null;
    },
    app
  );
}

/** Run the proof. */
async function main(): Promise<void> {
  if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'darwin') {
    throw new Error('This proof changes keychains and the home folder. It runs on a CI Mac only.');
  }
  const home = os.homedir();
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'dorkos-update-smoke-'));
  const feedDir = path.join(scratch, 'feed');
  mkdirSync(feedDir);
  const newApp = findPackagedApp();
  const newVersion = plistValue(newApp, 'CFBundleShortVersionString');

  const installed = installOlderRelease(newVersion, scratch);
  // Only the download needs it; the apps launched below must not get it.
  delete process.env.GH_TOKEN;
  const oldVersion = plistValue(installed, 'CFBundleShortVersionString');
  const newElectron = electronVersion(newApp);
  console.log(
    `[1/6] ${oldVersion} (Electron ${electronVersion(installed)}) will update to ` +
      `${newVersion} (Electron ${newElectron}).`
  );

  const { server, url } = await serveFeed(feedDir);
  const identity = createThrowawayIdentity(scratch);
  pointAtFeed(path.join(installed, 'Contents', 'Resources'), url);
  resign(installed, identity);
  resign(newApp, identity);
  await publishToFeed(newApp, newVersion, feedDir);
  turnTelemetryOff(home);
  console.log(`[2/6] Both apps signed with a throwaway certificate; feed on ${url}.`);

  const loginShell = createFakeLoginShell(scratch);
  allowUpdateChecks(false);
  let app = launchApp(installed, home, loginShell);
  try {
    await waitForServer(app);
    await quitApp(app);
    const before = plantData(home);
    console.log(`[3/6] ${oldVersion} started and quit; made-up data added to what it wrote.`);

    allowUpdateChecks(true);
    app = launchApp(installed, home, loginShell);
    await waitUntilStaged(home, STAGED_LINE, app);
    console.log(`[4/6] ${oldVersion} downloaded the update and Squirrel accepted it.`);

    await quitApp(app);
    await waitFor(`the bundle became ${newVersion}`, INSTALL_BUDGET_MS, () => {
      try {
        return plistValue(installed, 'CFBundleShortVersionString') === newVersion ? true : null;
      } catch {
        // Mid-swap: the bundle is briefly not there.
        return null;
      }
    });
    if (electronVersion(installed) !== newElectron) {
      throw new Error(`The updated app carries Electron ${electronVersion(installed)}.`);
    }
    run('codesign', ['--verify', '--deep', '--strict', installed]);
    console.log(`[5/6] The installed app is now ${newVersion}, Electron ${newElectron}.`);

    allowUpdateChecks(false);
    app = launchApp(installed, home, loginShell);
    await waitForServer(app);
    await quitApp(app);
    console.log(`[6/6] The updated app started and quit. ${assertDataKept(home, before)}`);
    console.log('Update smoke PASSED.');
  } catch (err) {
    console.error(`\n--- updater.log ---\n${readUpdaterLog(home)}`);
    console.error(`--- app output ---\n${app.output.slice(-100).join('\n')}\n---\n`);
    app.terminate('SIGKILL');
    throw err;
  } finally {
    server.close();
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err: unknown) => {
    console.error('\n[smoke-update] FAILED:\n');
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(1);
  });
}
