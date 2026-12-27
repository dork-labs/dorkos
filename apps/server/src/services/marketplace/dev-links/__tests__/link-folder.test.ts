/**
 * Which folder a dev link may use (DOR-2696), against a real filesystem.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DevLinkError } from '../errors.js';
import { checkLinkFolder } from '../link-folder.js';

let base: string;
let allowed: string;
let outside: string;
let home: string;
let work: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'link-folder-')));
  allowed = path.join(base, 'allowed');
  outside = path.join(base, 'outside');
  home = path.join(allowed, 'dork-home');
  work = path.join(allowed, 'work');
  await mkdir(path.join(home, 'stuff'), { recursive: true });
  await mkdir(work);
  await mkdir(path.join(outside, 'folder'), { recursive: true });
  await writeFile(path.join(outside, 'file'), 'x');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const check = (candidate: string) =>
  checkLinkFolder(candidate, { boundary: allowed, dorkHome: home });

/** The refusal a path gets, as every caller can read it. */
async function refusal(candidate: string) {
  const err = await check(candidate).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!(err instanceof DevLinkError)) throw new Error(`expected a DevLinkError for ${candidate}`);
  return { status: err.status, problem: err.toProblem(), tool: err.toBody() };
}

describe('checkLinkFolder', () => {
  it('takes a real folder inside the boundary', async () => {
    await expect(check(work)).resolves.toBe(work);
  });

  it('gives every path that leads outside one answer, whatever is there', async () => {
    // Purpose: one refusal for the whole rule, so every caller reads the same answer.
    const link = async (name: string, target: string) => {
      await symlink(target, path.join(allowed, name));
      return path.join(allowed, name);
    };
    const paths = [
      path.join(outside, 'missing'),
      path.join(outside, 'folder'),
      path.join(outside, 'file'),
      path.join(outside, 'file', 'below'),
      path.join(outside, 'missing', 'below'),
      await link('to-folder', path.join(outside, 'folder')),
      await link('to-file', path.join(outside, 'file')),
      await link('to-nothing', path.join(outside, 'missing')),
    ];
    const answers = await Promise.all(paths.map(refusal));
    expect(answers[0]).toMatchObject({
      status: 403,
      tool: { code: 'dev_link_path_not_allowed' },
    });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it('gives a link that sits outside the same answer, wherever inside it leads', async () => {
    // Purpose: the answer depends on where the path sits, not on what the link points to.
    const missing = await refusal(path.join(outside, 'missing'));
    const targets = {
      'to-allowed': work,
      'to-missing-allowed': path.join(allowed, 'missing'),
      'to-dork-home': path.join(home, 'stuff'),
    };
    for (const [name, target] of Object.entries(targets)) {
      await symlink(target, path.join(outside, name));
      expect(await refusal(path.join(outside, name)), name).toEqual(missing);
    }
  });

  it('refuses a path that climbs back in from outside the same way, whatever it passes', async () => {
    // Purpose: a `..` is refused by its spelling, before the path is followed.
    const through = (name: string) => `${outside}/${name}/../../allowed/work`;
    const present = await refusal(through('folder'));
    expect(present.status).toBe(400);
    expect(present.tool).not.toHaveProperty('realPath');
    expect(await refusal(through('missing'))).toEqual(present);
  });

  it('names the real folder for a link that stays inside', async () => {
    // Purpose: the card must name where the code lives, and the caller retries with it.
    const alias = path.join(allowed, 'alias');
    await symlink(work, alias);
    const { status, problem, tool } = await refusal(alias);
    expect(status).toBe(400);
    expect(problem).toMatchObject({ code: 'invalid_request', realPath: work });
    expect(tool).toMatchObject({
      code: 'dev_link_path_not_real',
      error: `That path is a link. Use ${work} instead.`,
    });
  });

  it("refuses a folder inside DorkOS's own data", async () => {
    // Purpose: a link must not alias what DorkOS manages.
    expect(await refusal(path.join(home, 'stuff'))).toMatchObject({
      status: 403,
      tool: { error: "A folder inside DorkOS's own data can't be linked." },
    });
  });

  it('says what is wrong with a path inside: nothing there, or not a folder', async () => {
    const file = path.join(allowed, 'file');
    await writeFile(file, 'x');
    expect(await refusal(path.join(allowed, 'missing'))).toMatchObject({
      status: 400,
      tool: { error: "That folder doesn't exist." },
    });
    expect(await refusal(file)).toMatchObject({
      status: 400,
      tool: { error: "That path isn't a folder DorkOS can read." },
    });
  });
});
