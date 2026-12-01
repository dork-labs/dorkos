/**
 * The owner-checks ratchet's lint rule (`eslint-rules/owner-checks.js`, spec `member-checks`
 * §11, V1): a file adds no owner test past its classed entry in `owner-checks.baseline.json`,
 * and the places exempt by name are not checked. Linted with the package's real config, so a
 * rule left unwired fails here.
 */
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: SERVER });

/** Linting the whole config takes a few seconds on a loaded machine. */
const LINT_TIMEOUT_MS = 30_000;

/** The rule's messages for `code` linted as if it were the file at `path`. */
async function owners(path: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${SERVER}${path}` });
  return result!.messages
    .filter((message) => message.ruleId === 'owner-checks/count')
    .map((message) => message.message);
}

const READS = [
  "import { readOwnerAccount } from '../core/auth/index.js';",
  "import type { MemberDirectory, Member } from '../core/member-checks/index.js';",
  'export const a = () => readOwnerAccount();',
  "export const b = (d: MemberDirectory) => d.ownerAccountOf('space');",
  "export const c = (member: Member) => member.level === 'owner';",
].join('\n');

describe('the owner-checks lint rule', { timeout: LINT_TIMEOUT_MS }, () => {
  it('V1: flags a plain owner read, a directory owner read and a level read in a file with no entry', async () => {
    // Purpose: fails if an editor would not show a new owner test at once.
    const messages = await owners('src/services/scratch/example.ts', READS);
    expect(messages).toEqual([
      expect.stringMatching(
        /^'readOwnerAccount' is an owner test, and this file now holds 1 \(baseline 0\)/u
      ),
      expect.stringMatching(/^'ownerAccountOf' is an owner test/u),
      expect.stringMatching(/^'level' is an owner test/u),
    ]);
  });

  it('V1: reads nothing in the places exempt by name, and only those', async () => {
    // Purpose: fails if the member checks' own module, the computer-owner wiring, the member
    // directory's wiring or the person gate's two files were counted, or if an exact file's
    // exemption widened to its neighbours.
    expect(await owners('src/services/core/member-checks/example.ts', READS)).toEqual([]);
    expect(await owners('src/startup/steps/computer-owner.ts', READS)).toEqual([]);
    expect(await owners('src/startup/member-directory.ts', READS)).toEqual([]);
    expect(await owners('src/services/core/person-gate/person-gate.ts', READS)).toEqual([]);
    expect(await owners('src/startup/person-gate.ts', READS)).toEqual([]);
    expect(await owners('src/startup/member-directory-old.ts', READS)).not.toEqual([]);
  });

  it('counts no literal field, schema field, import or type position', async () => {
    // Purpose: fails if a field that only states a value, or a type, were taken for an owner test.
    const code = [
      "import { z } from 'zod';",
      "import type { readOwnerAccount } from '../core/auth/index.js';",
      'type R = ReturnType<typeof readOwnerAccount>;',
      'export const schema = z.object({ ownerExists: z.literal(true) });',
      'export const fixed = { ownerExists: true, isOwner: false };',
      'export const nothing = (r?: R) => r;',
    ].join('\n');
    expect(await owners('src/services/scratch/example.ts', code)).toEqual([]);
  });

  it('allows a file its entry: the canvas save policy holds one owner read', async () => {
    // Purpose: fails if the rule ignored the baseline and flagged every counted site.
    // The file is a G11 site, so its entry stays until then.
    const code = [
      "import { readOwnerAccount } from '../../core/auth/index.js';",
      'export const ownerId = () => readOwnerAccount()?.id;',
    ].join('\n');
    expect(await owners('src/services/canvas/doc-channel/doc-source-policy.ts', code)).toEqual([]);
  });
});
