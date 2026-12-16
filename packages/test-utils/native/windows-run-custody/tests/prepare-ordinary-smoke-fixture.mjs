/** Cross-build the inert ordinary smoke executable with the existing custody toolchain. */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { checkedBytes } from '../../../src/run-custody/windows/artifact-files.mjs';
import {
  WINDOWS_CUSTODY_TARGETS,
  windowsCustodySha256,
} from '../../../src/run-custody/windows/build-inputs.mjs';
import {
  compileWindowsCustodyConsole,
  discoverWindowsCustodyToolchain,
} from '../../../src/run-custody/windows/build.mjs';

const source = 'ordinary-smoke-fixture.c';
const artifact = 'ordinary-smoke-fixture.exe';
const targets = WINDOWS_CUSTODY_TARGETS.filter(({ architecture }) => architecture !== 'ia32');

async function prepare(root) {
  const authored = fileURLToPath(new URL(source, import.meta.url));
  const before = await checkedBytes(authored, 16_384);
  const owner = await discoverWindowsCustodyToolchain();
  const records = [];
  for (const target of targets) {
    const scratch = await mkdtemp(join(root, '.ordinary-smoke-build-'));
    try {
      const input = join(scratch, source);
      await writeFile(input, before, { flag: 'wx' });
      const { compiler } = await compileWindowsCustodyConsole(
        owner,
        target,
        scratch,
        [source],
        artifact
      );
      const actual = await checkedBytes(input, 16_384);
      const current = await checkedBytes(authored, 16_384);
      if (!before.equals(actual) || !before.equals(current)) {
        throw new Error('The inert Windows smoke source changed during its build');
      }
      const bytes = await checkedBytes(join(scratch, artifact), 8 * 1024 * 1024);
      await writeFile(join(root, target.architecture + '-' + artifact), bytes, { flag: 'wx' });
      records.push({
        architecture: target.architecture,
        compiler,
        sourceSha256: windowsCustodySha256(before),
        fixtureSha256: windowsCustodySha256(bytes),
      });
    } finally {
      await rm(scratch, { recursive: true });
    }
  }
  return records;
}

if (import.meta.main) {
  const [output, ...rest] = process.argv.slice(2);
  if (process.platform !== 'win32' || process.arch !== 'x64' || !output || rest.length) {
    throw new Error('Supply the private output directory on the x64 Windows build host');
  }
  const records = await prepare(await realpath(output));
  process.stdout.write(JSON.stringify(records) + '\n');
}
