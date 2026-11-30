/** Portable verifier coverage. The synthetic PE files contain only headers. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  readWindowsInboxInputs,
  resolveWindowsInboxArtifact,
  verifyPreparedWindowsInbox,
  verifyWindowsInboxArtifact,
} from '../../../src/run-custody/windows/inbox-artifact.mjs';
import { emitWindowsInboxArtifact } from '../../../src/run-custody/windows/inbox-build.mjs';

const sourceOrigin = 'packages/test-utils/native/windows-run-custody/inbox';
const inputs = Object.fromEntries(
  [
    'binding.gyp',
    'directory-binding.c',
    'private-directory.c',
    'private-directory.h',
    'private-record.c',
    'private-record.h',
  ].map((name) => [name, Buffer.from(`synthetic ${name}`)])
);
const arches = {
  x64: { machine: 0x8664, magic: 0x20b },
  arm64: { machine: 0xaa64, magic: 0x20b },
  ia32: { machine: 0x14c, magic: 0x10b },
};
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const node = '24.19.0';

function header(architecture, flags = 0x2002) {
  const { machine, magic } = arches[architecture];
  const pe = 0x80;
  const optional = pe + 24;
  const optionalSize = 240;
  const image = Buffer.alloc(optional + optionalSize);
  image.write('MZ');
  image.writeUInt32LE(pe, 0x3c);
  image.write('PE\0\0', pe);
  image.writeUInt16LE(machine, pe + 4);
  image.writeUInt16LE(optionalSize, pe + 20);
  image.writeUInt16LE(flags, pe + 22);
  image.writeUInt16LE(magic, optional);
  return image;
}

function fixture(architecture = 'x64', artifact = header(architecture)) {
  const manifest = Buffer.from(
    JSON.stringify({
      origin: sourceOrigin,
      protocolVersion: 1,
      architecture,
      node,
      artifactSha256: hash(artifact),
      sourceSha256: Object.fromEntries(
        Object.entries(inputs).map(([name, bytes]) => [name, hash(bytes)])
      ),
    })
  );
  return {
    manifest,
    artifact,
    expected: { architecture, node, manifestSha256: hash(manifest), sources: inputs },
  };
}

test('binds each eligible Node architecture to the exact reviewed inbox artifact', () => {
  for (const [architecture, { machine }] of Object.entries(arches)) {
    const input = fixture(architecture);
    assert.deepEqual(verifyWindowsInboxArtifact(input), {
      architecture,
      machine,
      sha256: hash(input.artifact),
    });
  }
});

test('rejects a mismatched Node selection before any native load', () => {
  const input = fixture();
  assert.throws(
    () =>
      verifyWindowsInboxArtifact({
        ...input,
        expected: { ...input.expected, node: '22.17.1' },
      }),
    /build protocol, Node or architecture/
  );
});

test('rejects changes to the independently selected manifest or compiled artifact', () => {
  const input = fixture();
  assert.throws(
    () =>
      verifyWindowsInboxArtifact({
        ...input,
        manifest: Buffer.concat([input.manifest, Buffer.from('\n')]),
      }),
    /manifest digest/
  );
  const changed = Buffer.from(input.artifact);
  changed[changed.length - 1] = 1;
  assert.throws(() => verifyWindowsInboxArtifact({ ...input, artifact: changed }), /addon digest/);
});

test('checks the prepared library architecture and image type as well as its digest', () => {
  assert.throws(() => verifyWindowsInboxArtifact(fixture('x64', header('arm64'))), /architecture/);
  assert.throws(
    () => verifyWindowsInboxArtifact(fixture('x64', header('x64', 0x0002))),
    /dynamic library/
  );
});

test('fails closed when the explicitly selected artifact directory is missing', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'dorkos-windows-inbox-verifier-'));
  try {
    await assert.rejects(
      resolveWindowsInboxArtifact({
        ...fixture().expected,
        directory: join(parent, 'missing'),
      }),
      /prepared Windows custody inbox addon or authored sources are missing/
    );
  } finally {
    await rm(parent, { recursive: true });
  }
});

test('emits the exact pair and rejects it when an authored input changes', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'dorkos-windows-inbox-build-'));
  try {
    const sourceRoot = join(parent, 'src');
    await mkdir(sourceRoot);
    await Promise.all(
      Object.entries(inputs).map(([name, bytes]) => writeFile(join(sourceRoot, name), bytes))
    );
    const artifact = header('x64');
    const sources = await readWindowsInboxInputs(sourceRoot);
    const selection = await emitWindowsInboxArtifact({
      artifact,
      architecture: 'x64',
      node,
      sources,
      sourceRoot,
      parent,
    });
    assert.deepEqual((await readdir(selection.directory)).sort(), [
      'custody_inbox.json',
      'custody_inbox.node',
    ]);
    assert.equal(selection.artifactSha256, hash(artifact));
    assert.equal((await verifyPreparedWindowsInbox(selection, sourceRoot)).sha256, hash(artifact));

    await writeFile(join(sourceRoot, 'private-record.c'), 'updated source');
    await assert.rejects(
      verifyPreparedWindowsInbox(selection, sourceRoot),
      /current authored inputs/
    );
  } finally {
    await rm(parent, { recursive: true });
  }
});
