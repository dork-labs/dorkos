import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initConfigManager } from '../config-manager.js';
import {
  configReader,
  configReadWriter,
  configWriter,
  setConfigPort,
  type ConfigSectionWriter,
} from '../config-port.js';

const SERVICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SIDES = JSON.parse(
  readFileSync(path.resolve(SERVICES, '../../eslint-rules/sides.json'), 'utf8')
) as { sides: { computer: string[] } };

/** Every non-test .ts file under one computer-side entry of the side map. */
function sourceFiles(entry: string): string[] {
  const full = path.join(SERVICES, entry);
  if (entry.endsWith('.ts')) return [full];
  return (readdirSync(full, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts') && !name.split(path.sep).includes('__tests__'))
    .map((name) => path.join(full, name));
}

describe('the config port', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'config-port-'));
  });
  afterEach(() => {
    setConfigPort(null);
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads and writes the configManager singleton while unwired', () => {
    // Purpose: fails if a computer file reading through the port stopped seeing what a Mac holds.
    const manager = initConfigManager(directory);
    expect(configReader().get('runtimes')).toEqual(manager.get('runtimes'));
    const runtimes = manager.get('runtimes');
    configReadWriter().set('runtimes', { ...runtimes, maxAgentChats: 7 });
    expect(manager.get('runtimes').maxAgentChats).toBe(7);
  });

  it('lets the computer writer take only runtimes and providers', () => {
    // Purpose: fails if the narrow writer would type-check a write to another section.
    const writes: string[] = [];
    const writer: ConfigSectionWriter = { set: (key) => void writes.push(key) };
    writer.set('providers', {});
    // @ts-expect-error -- `permissions` is not a section the computer writes.
    writer.set('permissions', undefined);
    expect(writes).toEqual(['providers', 'permissions']);
  });

  it('refuses a cast write to another section at run time, unwired or wired', () => {
    // Purpose: fails if the write limit is only a type, so a cast could reach permissions.
    initConfigManager(directory);
    const sneak = (key: string) => () => configWriter().set(key as 'providers', {} as never);
    expect(sneak('permissions')).toThrow(/only runtimes and providers/u);
    const writes: string[] = [];
    setConfigPort({ reader: configReader(), writer: { set: (key) => void writes.push(key) } });
    expect(() => configReadWriter().set('permissions' as 'providers', {} as never)).toThrow(
      /only runtimes and providers/u
    );
    expect(writes).toEqual([]);
  });

  it('is the only way computer-side code reaches config-manager', () => {
    // Purpose: fails if a computer-side file imports core/config-manager again instead of the port.
    const offenders = SIDES.sides.computer
      .flatMap(sourceFiles)
      .filter((file) => /config-manager(\.js)?['"]/u.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SERVICES, file));
    expect(offenders).toEqual([]);
  });
});
