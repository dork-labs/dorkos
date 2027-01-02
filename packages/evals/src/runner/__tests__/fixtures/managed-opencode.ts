import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Write an inert wrapper and a header for the selected machine. Neither file can run. */
export async function managedOpenCodeFixture(home: string, arch: 'x64' | 'arm64') {
  const modules = path.join(home, 'runtimes', 'opencode', 'node_modules');
  const pkg = path.join(modules, 'opencode-ai');
  const exe = path.join(pkg, 'bin', 'opencode.exe');
  await mkdir(path.join(modules, '.bin'), { recursive: true });
  await writeFile(path.join(modules, '.bin', 'opencode.cmd'), 'inert');

  return {
    exe,
    async install(version: string) {
      await mkdir(path.dirname(exe), { recursive: true });
      await writeFile(
        path.join(pkg, 'package.json'),
        JSON.stringify({ name: 'opencode-ai', version, bin: { opencode: 'bin/opencode.exe' } })
      );
      // An inert PE header, never launched. One section and a 240-byte optional header.
      const image = Buffer.alloc(368);
      image.write('MZ');
      image.writeUInt32LE(64, 60);
      image.writeUInt32LE(0x4550, 64);
      image.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 68);
      image.writeUInt16LE(1, 70);
      image.writeUInt16LE(240, 84);
      image.writeUInt16LE(2, 86);
      image.writeUInt16LE(0x020b, 88);
      await writeFile(exe, image);
    },
  };
}
