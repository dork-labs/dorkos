import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type {
  ComputerBackend,
  ComputerIdentity,
} from '../../apps/server/src/services/computers/backend/types.js';
import archive from '../../apps/server/src/services/computers/backend/opencode-plugin-archive.json' with { type: 'json' };

const STOCK_BASE = '9d4c6bb22b3530e010c3780f365a9c1949bd1f89';
const SOURCE = 'apps/server/src/services/computers';
const sourceFiles = [
  'backend/artifact-installer.ts',
  'backend/artifact-pins.ts',
  'backend/lima-backend.ts',
  'backend/lima-config.ts',
  'backend/private-storage.ts',
  'backend/subprocess.ts',
  'backend/types.ts',
  'guest/desktop-helper.ts',
  'guest/guest-recipe.ts',
] as const;
const readGit = promisify(execFile);

/** Load the pinned pre-change stock lifecycle from Git objects into this run's private directory. */
export async function legacyStockBackend(
  evidence: string,
  storageRoot: string
): Promise<ComputerBackend> {
  const baseline = join(evidence, 'legacy-stock');
  await mkdir(baseline, { mode: 0o700 });
  await mkdir(join(baseline, 'backend'), { mode: 0o700 });
  await mkdir(join(baseline, 'guest'), { mode: 0o700 });
  for (const file of sourceFiles) {
    const { stdout } = await readGit('git', ['show', `${STOCK_BASE}:${SOURCE}/${file}`], {
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    });
    await writeFile(join(baseline, file), stdout, { flag: 'wx', mode: 0o600 });
  }
  const legacy = (await import(pathToFileURL(join(baseline, 'backend/lima-backend.ts')).href)) as {
    LimaComputerBackend: new (options: { storageRoot: string }) => ComputerBackend;
  };
  return new legacy.LimaComputerBackend({ storageRoot });
}

const observeStockDisk = `
import json, sys
from pathlib import Path
root = Path('/home/agent/.config/opencode')
marker = Path('/home/agent/project/dorkos-qualification-stock-marker')
phase, expected, version = sys.argv[1:]
assert not root.is_symlink()
entries = {item.name for item in root.iterdir()}
if phase == 'legacy':
    assert entries == {'opencode.json'}
    with marker.open('x', encoding='utf8') as output:
        output.write(expected)
else:
    assert marker.read_text(encoding='utf8') == expected
    assert {'package-lock.json', 'node_modules', 'package.json'} <= entries
    plugin = root / 'node_modules/@opencode-ai/plugin/package.json'
    assert json.loads(plugin.read_text(encoding='utf8'))['version'] == version
print(phase)
`;

/** Verify the stock layout and same retained marker on opposite sides of an owned upgrade. */
export async function observeStockUpgrade(
  backend: Pick<ComputerBackend, 'exec'>,
  identity: ComputerIdentity,
  phase: 'legacy' | 'upgraded',
  marker = randomUUID()
): Promise<string> {
  const result = await backend.exec(identity, {
    argv: ['/usr/bin/python3', '-c', observeStockDisk, phase, marker, archive.version],
    timeoutMs: 10_000,
  });
  assert(
    result.exitCode === 0 && result.stdout.trim() === phase,
    `QUALIFICATION_STOCK_${phase.toUpperCase()}_DISK_UNPROVEN`
  );
  return marker;
}

/** Stop a known qualification generation even when readiness masks its physical running state. */
export async function returnQualificationGuest(
  backend: Pick<ComputerBackend, 'status' | 'stop'>,
  identity: ComputerIdentity,
  attemptedGeneration: number
) {
  const observation = await backend.status(identity);
  if (observation.generation > attemptedGeneration)
    return { ...observation, phase: 'uncertain' as const };
  if (observation.phase === 'stopped' || observation.phase === 'missing') return observation;
  // Unknown, unowned state cannot authorize a stop. The backend also rechecks
  // the exact owner, configuration and physical observation before acting.
  if (observation.generation < 1) return observation;
  const generation = attemptedGeneration + 1;
  const stopped = await backend.stop(identity, generation);
  return stopped.phase === 'stopped' && stopped.generation === generation
    ? stopped
    : { ...stopped, phase: 'uncertain' as const };
}
