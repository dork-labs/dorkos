/**
 * The member directory's slot ban (`MEMBER_DIRECTORY_SLOT_BAN` in the server's ESLint
 * config; spec `member-checks` G4, Security's ruling): only `startup/member-directory.ts`
 * may import `setMemberDirectory`, from the port or the member-checks barrel. Linted with
 * the package's real config, over a file in every folder of the server, so the row goes
 * red if the ban narrows or its exemptions widen. The one folder ESLint skips,
 * `core-extensions/`, is read as text instead, so the ban has no unseen folder.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const SRC = `${SERVER}src/`;
const eslint = new ESLint({ cwd: SERVER });

/** Each way to name the slot's setter: the port, the barrel, and the port from its own folder. */
const SPECIFIERS = [
  '../services/core/member-checks/member-directory.js',
  '../services/core/member-checks/index.js',
  '../services/core/member-checks',
  './member-directory.js',
];

/** Whether the slot ban fires on `code` linted as if it were the file at `path` (under `src/`). */
async function banned(path: string, code: string): Promise<boolean> {
  const [result] = await eslint.lintText(code, { filePath: `${SRC}${path}` });
  return result!.messages.some(
    (message) =>
      message.ruleId === '@typescript-eslint/no-restricted-imports' &&
      message.message.includes('Only startup/member-directory.ts fills the member directory')
  );
}

/** One made-up file in every folder of `src/` and of `src/services/`, and one at the top. */
function everyFolder(): string[] {
  const dirs = (root: string) =>
    readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== '__tests__')
      .map((entry) => entry.name);
  const top = dirs(SRC).filter((name) => name !== 'services');
  const services = dirs(`${SRC}services/`).map((name) => `services/${name}`);
  return [
    'example.ts',
    ...[...top, ...services].map((dir) => `${dir}/example.ts`),
    'services/core/member-checks/example.ts',
    'startup/example.ts',
  ];
}

/** Every source file under `src/core-extensions/`, which the server's lint skips. */
function unlintedSources(dir = `${SRC}core-extensions/`): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = `${dir}${entry.name}`;
    if (entry.isDirectory())
      return entry.name === 'node_modules' ? [] : unlintedSources(`${full}/`);
    return /\.(?:[cm]?[jt]sx?)$/u.test(entry.name) ? [full] : [];
  });
}

describe('only startup fills the member directory', () => {
  it('refuses setMemberDirectory in every folder of the server, by every name', async () => {
    // Purpose: fails if the ban were dropped from a folder (an exemption widened) or
    // stopped seeing the barrel, the port or the port's own folder.
    const files = everyFolder();
    expect(files.length).toBeGreaterThan(40);
    // The bundled extensions are outside the server's lint altogether; nothing else may be.
    const unlinted: string[] = [];
    for (const file of files) if (await eslint.isPathIgnored(`${SRC}${file}`)) unlinted.push(file);
    expect(unlinted).toEqual(['core-extensions/example.ts']);
    const missed: string[] = [];
    for (const file of files.filter((f) => !unlinted.includes(f))) {
      for (const from of SPECIFIERS) {
        if (!(await banned(file, `import { setMemberDirectory } from '${from}';`))) {
          missed.push(`${file} <- ${from}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it('the bundled extensions, which no lint reads, never name the setter', () => {
    // Purpose: fails if code in the one unlinted folder imported, re-exported or aliased
    // setMemberDirectory, by any path: the name itself may not appear there.
    const sources = unlintedSources();
    expect(sources.length).toBeGreaterThan(0);
    const naming = sources.filter((file) =>
      readFileSync(file, 'utf-8').includes('setMemberDirectory')
    );
    expect(naming.map((file) => file.slice(SRC.length))).toEqual([]);
  });

  it('lets the one startup file and tests fill it, and anyone read it', async () => {
    // Purpose: fails if the startup file lost its exemption, or the ban grew to the
    // port's reading functions.
    const fill =
      "import { setMemberDirectory } from '../services/core/member-checks/member-directory.js';";
    expect(await banned('startup/member-directory.ts', fill)).toBe(false);
    expect(await banned('routes/__tests__/example.test.ts', fill)).toBe(false);
    const read =
      "import { memberDirectory } from '../services/core/member-checks/member-directory.js';";
    expect(await banned('routes/example.ts', read)).toBe(false);
  });
});
