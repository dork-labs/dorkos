/**
 * The capability caller's owner reader slot (DOR-5313; Security t2d, the same ruling as the
 * other slot setters): only `startup/steps/core-stores.ts` may import `setCallerOwnerReader`,
 * and tests. Linted with the real config, file by file across every block that sets
 * `@typescript-eslint/no-restricted-imports`, so a block that drops the ban (rule options
 * replace rather than merge) or an exemption that widens fails here.
 */
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const linter = new ESLint({ cwd: SERVER });

/** Linting the whole config takes a few seconds on a loaded machine. */
const LINT_TIMEOUT_MS = 30_000;

/** Whether importing `name` from `from`, linted as the file at `path`, is refused by the ban. */
async function refused(path: string, from: string, name = 'setCallerOwnerReader') {
  const code = `import { ${name} } from '${from}';\nexport const used = ${name};\n`;
  const [result] = await linter.lintText(code, { filePath: `${SERVER}${path}` });
  return result!.messages.some(
    (message) =>
      message.ruleId === '@typescript-eslint/no-restricted-imports' &&
      message.message.includes('core-stores.ts hands the capability caller')
  );
}

describe('the capability caller’s owner reader slot', { timeout: LINT_TIMEOUT_MS }, () => {
  it.each([
    ['a route beside it', 'src/routes/scratch-example.ts', './capability-caller.js'],
    ['a service', 'src/services/core/scratch-example.ts', '../../routes/capability-caller.js'],
    [
      'the spaces code',
      'src/services/spaces/scratch-example.ts',
      '../../routes/capability-caller.js',
    ],
    [
      'the step that binds the registry',
      'src/startup/steps/capabilities.ts',
      '../../routes/capability-caller.js',
    ],
    [
      'another startup step',
      'src/startup/steps/scratch-example.ts',
      '../../routes/capability-caller.js',
    ],
    ['the server root', 'src/scratch-example.ts', './routes/capability-caller.js'],
    ['the HTTP layer', 'src/http/scratch-example.ts', '../routes/capability-caller.js'],
    ['lib', 'src/lib/scratch-example.ts', '../routes/capability-caller.js'],
  ])('refuses the setter in %s', async (_where, path, from) => {
    // Purpose: fails if any block that sets the rule stops restating the ban.
    expect(await refused(path, from)).toBe(true);
  });

  it('lets only the step that builds the reader set it, and tests', async () => {
    // Purpose: fails if the exemption widens past core-stores.ts and tests.
    expect(
      await refused('src/startup/steps/core-stores.ts', '../../routes/capability-caller.js')
    ).toBe(false);
    expect(
      await refused('src/routes/__tests__/scratch-example.test.ts', '../capability-caller.js')
    ).toBe(false);
  });

  it('bans the setter alone: the caller itself may be imported anywhere', async () => {
    expect(
      await refused('src/routes/scratch-example.ts', './capability-caller.js', 'callerOfRequest')
    ).toBe(false);
  });
});
