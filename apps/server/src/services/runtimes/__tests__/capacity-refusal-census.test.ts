/**
 * The capacity-refusal census (DOR-5754, ADR 261223-012246): no runtime adapter
 * refuses a turn because something is full.
 *
 * A limit guards only a real, scarce resource, and a full one waits. The wait
 * is decided at the one admission (`runs/admission.ts`), the same for every
 * runtime, or inside an adapter only as a wait for its own processes (the warm
 * slot wait). So an adapter's source has no capacity error class, throws none,
 * and names no capacity refusal code. The retired session-record refusal
 * (`SessionCapacityError`, `session_capacity_reached`, `MAX_SESSIONS`) stays
 * gone everywhere on the server and in the shared package.
 *
 * When this fails: make the new limit wait. Put it behind admission, or wait
 * for the resource the way `session-pump-registry.ts` waits for a warm slot,
 * and name its setting in the waiting message.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNTIMES = path.resolve(here, '..');
const SERVER_SRC = path.resolve(RUNTIMES, '../..');
const SHARED_SRC = path.resolve(SERVER_SRC, '../../../packages/shared/src');

/** Every non-test TypeScript source file under `root`. */
function sources(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .filter((file) => !file.split(path.sep).includes('__tests__') && !/\.test\.ts$/.test(file))
    .map((file) => path.join(root, file));
}

/** `file:line: text` for every line of `files` that matches `pattern`. */
function hits(files: string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, n) =>
        pattern.test(line) ? [`${path.relative(SERVER_SRC, file)}:${n + 1}: ${line.trim()}`] : []
      )
  );
}

/** A capacity error class, a throw of one, or a capacity refusal code. */
const ADAPTER_REFUSAL =
  /class \w*(Capacity|Full|TooMany)\w*Error|throw new \w*(Capacity|Full|TooMany)\w*Error|['"][a-z_]*(capacity|too_many)[a-z_]*['"]|['"][a-z_]+_full['"]/;

/** The session-record refusal this census retired. */
const RETIRED = /SessionCapacityError|session_capacity_reached|SESSIONS\.MAX_SESSIONS/;

describe('capacity refusal census', () => {
  const adapterFiles = sources(RUNTIMES);

  it('reads every runtime adapter', () => {
    // A literal floor, so a broken walk cannot pass on nothing.
    expect(adapterFiles.length).toBeGreaterThan(200);
    for (const runtime of ['claude-code', 'codex', 'opencode'])
      expect(adapterFiles.some((file) => file.includes(`${path.sep}${runtime}${path.sep}`))).toBe(
        true
      );
  });

  it('finds no capacity refusal in any runtime adapter', () => {
    expect(hits(adapterFiles, ADAPTER_REFUSAL)).toEqual([]);
  });

  it('keeps the retired session-record refusal gone from the server and shared package', () => {
    expect(hits([...sources(SERVER_SRC), ...sources(SHARED_SRC)], RETIRED)).toEqual([]);
  });

  it('would catch the refusal it retired', () => {
    expect(ADAPTER_REFUSAL.test('throw new SessionCapacityError(50);')).toBe(true);
    expect(ADAPTER_REFUSAL.test("code: 'session_capacity_reached',")).toBe(true);
    expect(ADAPTER_REFUSAL.test("return { code: 'machine_full' };")).toBe(true);
  });
});
