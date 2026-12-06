import { execFile } from 'node:child_process';
import { posix } from 'node:path';
import { promisify } from 'node:util';
import type { DockerEndpointInvocation } from './selected-docker-endpoint.js';

const exec = promisify(execFile);
const operatingSystems = new Set(
  'aix android darwin dragonfly freebsd hurd illumos ios js linux nacl netbsd openbsd plan9 solaris windows zos'.split(
    ' '
  )
);
const architectures = new Set(
  '386 amd64 amd64p32 arm armbe arm64 arm64be ppc64 ppc64le loong64 mips mipsle mips64 mips64le mips64p32 mips64p32le ppc riscv riscv64 s390 s390x sparc sparc64 wasm'.split(
    ' '
  )
);

function architecture(arch: string, variant = ''): [string, string] {
  arch = arch.toLowerCase();
  variant = variant.toLowerCase();
  if (arch === 'i386') return ['386', ''];
  if (['x86_64', 'x86-64', 'amd64'].includes(arch))
    return ['amd64', variant === 'v1' ? '' : variant];
  if (['aarch64', 'arm64'].includes(arch))
    return [
      'arm64',
      ['8', 'v8', 'v8.0'].includes(variant)
        ? ''
        : ['9', '9.0', 'v9.0'].includes(variant)
          ? 'v9'
          : variant,
    ];
  if (arch === 'armhf') return ['arm', 'v7'];
  if (arch === 'armel') return ['arm', 'v6'];
  if (arch === 'arm')
    return [
      'arm',
      ['', '7'].includes(variant)
        ? 'v7'
        : ['5', '6', '8'].includes(variant)
          ? 'v' + variant
          : variant,
    ];
  return [arch, variant];
}

/** Match Docker CLI v29.9.2's vendored containerd Parse and Moby formatPlatform wire value. */
export function dockerPlatform(value: string, host?: { os: string; arch: string }): string {
  const parts = value.split('/');
  const os = /^([A-Za-z0-9_-]+)(?:\(([A-Za-z0-9_.%-]*)((?:\+[A-Za-z0-9_.%-]+)*)\))?$/u.exec(
    parts[0] ?? ''
  );
  if (!os || parts.length > 3 || parts.slice(1).some((part) => !/^[A-Za-z0-9_.-]+$/u.test(part)))
    throw new Error('Invalid Docker platform.');
  // These options are parsed by containerd but omitted by Moby's formatPlatform.
  for (const option of [os[2] ?? '', ...(os[3] ?? '').split('+')]) decodeURIComponent(option);
  let system = os[1]!.toLowerCase();
  if (system === 'macos') system = 'darwin';
  let [arch, variant] = architecture(parts[1] ?? parts[0]!, parts[2]);
  if (parts.length === 1) {
    if (!host) throw new Error('Docker client platform is required.');
    if (operatingSystems.has(system)) {
      arch = host.arch;
      // Docker uses a CPU probe for 32-bit ARM host variants; do not guess it.
      if (arch === 'arm') throw new Error('Docker ARM host variant is unavailable.');
      variant = '';
    } else {
      if (!architectures.has(arch)) throw new Error('Invalid Docker platform.');
      system = host.os;
    }
  }
  if (parts.length < 3 && arch === 'arm' && variant === 'v7') variant = '';
  if (parts.length === 3 && arch === 'arm64' && !variant) variant = 'v8';
  return posix.join(system, arch, variant);
}

/** Capture an explicit platform without substituting this Node process's host for Docker's. */
export async function selectedDockerPlatform(
  invocation: DockerEndpointInvocation,
  signal: AbortSignal
): Promise<string | undefined> {
  const value = invocation.env.DOCKER_DEFAULT_PLATFORM;
  if (!value) return undefined;
  let host: { os: string; arch: string } | undefined;
  if (!value.includes('/')) {
    const { stdout } = await exec(
      invocation.executable,
      [...invocation.selectorArgs, 'version', '--format', '{{.Client.Os}}/{{.Client.Arch}}'],
      {
        cwd: invocation.cwd,
        env: invocation.env,
        signal,
        timeout: 5_000,
        maxBuffer: 1_024,
        windowsHide: true,
      }
    );
    const match = /^([a-z0-9]+)\/([a-z0-9]+)\r?\n?$/u.exec(stdout);
    if (!match || !operatingSystems.has(match[1]!) || !architectures.has(match[2]!))
      throw new Error('Docker client platform is unavailable.');
    host = { os: match[1]!, arch: match[2]! };
  }
  return dockerPlatform(value, host);
}
