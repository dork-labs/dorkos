/** Build the same inert source using only a native SDK and its installed apphost pack. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import {
  matchesWindowsImage,
  PE_MACHINE,
} from '../../../apps/server/src/services/runtimes/opencode/providers/windows-image.ts';

async function requireArmImage(file) {
  const bytes = await readFile(file);
  assert.ok(
    matchesWindowsImage(
      PE_MACHINE.arm64,
      bytes.length,
      (into, offset) => bytes.copy(into, 0, offset, offset + into.length),
      true
    ),
    'Expected a native Windows ARM64 console image'
  );
}

/**
 * Supply the native SDK with only the fixture's profile and required system paths.
 *
 * @internal Exported for testing.
 */
export function armFixtureEnvironment(systemRoot, home, cwd) {
  return {
    SystemRoot: systemRoot,
    PATH: join(systemRoot, 'System32'),
    TEMP: cwd,
    TMP: cwd,
    USERPROFILE: home,
    // NuGet looks up machine settings under Program Files even with --configfile.
    PROGRAMFILES: join(cwd, 'program-files'),
    PROGRAMDATA: join(cwd, 'program-data'),
    APPDATA: join(cwd, 'app-data'),
    LOCALAPPDATA: join(cwd, 'local-app-data'),
    NUGET_PACKAGES: join(cwd, 'packages'),
    DOTNET_CLI_HOME: home,
    DOTNET_NOLOGO: '1',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true',
  };
}

/** The x64 Framework compiler cannot produce an ARM64 apphost. Refuse emulation. */
export async function buildArmFixture(home, subject) {
  const dotnet = join(process.env.ProgramFiles, 'dotnet', 'dotnet.exe');
  await requireArmImage(dotnet);
  const cwd = await mkdtemp(join(home, 'build-'));
  const env = armFixtureEnvironment(process.env.SystemRoot, home, cwd);
  await Promise.all(
    [env.PROGRAMFILES, env.PROGRAMDATA, env.APPDATA, env.LOCALAPPDATA].map((path) => mkdir(path))
  );
  const run = (...args) =>
    execFileSync(dotnet, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  const version = /^(\d+)\.\d+\.\d+$/.exec(run('--version').trim());
  assert.ok(version && Number(version[1]) >= 8, 'A native .NET 8+ SDK is required');
  await copyFile(join(import.meta.dirname, 'fixture.cs'), join(cwd, 'fixture.cs'));
  await writeFile(
    join(cwd, 'opencode.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <TargetFramework>net${version[1]}.0</TargetFramework>
      <OutputType>Exe</OutputType>
      <RuntimeIdentifier>win-arm64</RuntimeIdentifier>
      <SelfContained>false</SelfContained>
    </PropertyGroup>
  </Project>`
  );
  await writeFile(
    join(cwd, 'NuGet.Config'),
    '<configuration><packageSources><clear /></packageSources></configuration>'
  );
  run('restore', '--configfile', 'NuGet.Config');
  run('build', '--no-restore', '--disable-build-servers', '--output', dirname(subject));
  await requireArmImage(subject);
}
