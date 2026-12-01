/**
 * The computer-owner slot (member checks G10; Security t2d, the same ruling as the other slot
 * setters): only `startup/steps/computer-owner.ts` may import `setComputerOwner`, and tests.
 * Linted with the real config across every block that sets
 * `@typescript-eslint/no-restricted-imports`, so a block that drops the ban fails here.
 */
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const linter = new ESLint({ cwd: SERVER });
const PORT = 'services/core/computer-owner/computer-owner.js';

/** Whether importing `name` from the port, linted as the file at `path`, is refused by the ban. */
async function refused(path: string, from: string, name = 'setComputerOwner') {
  const code = `import { ${name} } from '${from}';\nexport const used = ${name};\n`;
  const [result] = await linter.lintText(code, { filePath: `${SERVER}${path}` });
  return result!.messages.some(
    (message) =>
      message.ruleId === '@typescript-eslint/no-restricted-imports' &&
      message.message.includes('fills the computer-owner check')
  );
}

describe('the computer-owner slot', { timeout: 30_000 }, () => {
  it.each([
    ['a route', 'src/routes/scratch-example.ts', `../${PORT}`],
    [
      'a service',
      'src/services/session/scratch-example.ts',
      '../core/computer-owner/computer-owner.js',
    ],
    [
      'the spaces code',
      'src/services/spaces/scratch-example.ts',
      '../core/computer-owner/computer-owner.js',
    ],
    ['the person gate step', 'src/startup/person-gate.ts', `../${PORT}`],
    ['another startup step', 'src/startup/steps/scratch-example.ts', `../../${PORT}`],
    ['the server root', 'src/scratch-example.ts', `./${PORT}`],
    ['lib', 'src/lib/scratch-example.ts', `../${PORT}`],
  ])('refuses the setter in %s', async (_where, path, from) => {
    // Purpose: fails if any block that sets the rule stops restating the ban.
    expect(await refused(path, from)).toBe(true);
  });

  it('lets only the step that composes the check set it, and tests; the check itself is free', async () => {
    // Purpose: fails if the exemption widens past the step and tests, or the ban grows to the getter.
    expect(await refused('src/startup/steps/computer-owner.ts', `../../${PORT}`)).toBe(false);
    expect(await refused('src/routes/__tests__/scratch-example.test.ts', `../../${PORT}`)).toBe(
      false
    );
    expect(await refused('src/routes/scratch-example.ts', `../${PORT}`, 'computerOwner')).toBe(
      false
    );
  });
});
