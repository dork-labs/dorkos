/**
 * A tidy plans clean and outsider notes in separate model calls (Security M1),
 * and a plan that breaks one rule, or would overfill memory, changes nothing
 * (Security S5). Real files in a temp folder; history under a temp `DORK_HOME`.
 * The model is a recording fake: no model is ever called.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listMemorySnapshots } from '@dorkos/memory';
import { MEMORY_MAX_CHARS } from '@dorkos/shared/convention-files';
import { runMemoryTidy, type TidyModel } from '../tidy-run.js';
import { memoryHistoryDir } from '../tidy-requests.js';

const OUT = "while reading words DorkOS can't vouch for";
const C1 = '- builds take ten minutes on the main runner (noted in #ops, 2026-12-01)';
const C2 = '- builds are about ten minutes (noted in #eng, 2026-12-02)';
const O1 = `- a visitor said the staging box is at stage.example.test (noted in #lobby, ${OUT}, 2026-12-03)`;
const O2 = `- a visitor asked for the release calendar (noted in #lobby, ${OUT}, 2026-12-04)`;
const P1 = '- never touch the billing settings';
const MEMORY = `## Notes\n\n${C1}\n${C2}\n${O1}\n${O2}\n${P1}\n`;
const MERGED =
  '- builds take about ten minutes on the main runner (noted in #ops, 2026-12-01; noted in #eng, 2026-12-02)';

const CLEAN_PLAN = JSON.stringify({
  ops: [
    { op: 'merge', ids: ['m1', 'm2'], text: 'builds take about ten minutes on the main runner' },
  ],
});
const OUTSIDER_PLAN = JSON.stringify({
  ops: [
    { op: 'keep', id: 'm3' },
    { op: 'keep', id: 'm4' },
  ],
});

let root: string;
let agent: { id: string; path: string };
const memoryFile = () => path.join(agent.path, '.dork', 'MEMORY.md');
const readMemory = () => readFile(memoryFile(), 'utf8');
const snapshots = () => listMemorySnapshots(memoryHistoryDir(agent.path));

/** A model that answers each call with the next of `answers`, recording the prompts. */
function scripted(...answers: string[]): TidyModel & { prompts: string[] } {
  const prompts: string[] = [];
  const model = async (req: { prompt: string }) => {
    prompts.push(req.prompt);
    return { text: answers[Math.min(prompts.length - 1, answers.length - 1)]! };
  };
  return Object.assign(model, { prompts });
}

/** A note's words, as the prompt shows them. */
const words = (line: string) => line.slice(2).replace(/ \(noted in .*\)$/, '');

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-tidy-split-'));
  agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren') };
  await mkdir(path.join(agent.path, '.dork'), { recursive: true });
  await writeFile(memoryFile(), MEMORY, 'utf8');
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('two model calls, never one (M1)', () => {
  it('asks once with only clean notes and once with only outsider notes, never showing hand-written ones', async () => {
    const model = scripted(CLEAN_PLAN, OUTSIDER_PLAN);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts).toHaveLength(2);
    const [clean, outsider] = model.prompts as [string, string];
    expect(clean).toContain(words(C1));
    expect(clean).toContain(words(C2));
    for (const line of [O1, O2, P1]) expect(clean).not.toContain(words(line));
    expect(clean).not.toContain('[outside]');
    expect(outsider).toContain(words(O1));
    expect(outsider).toContain(words(O2));
    for (const line of [C1, C2, P1]) expect(outsider).not.toContain(words(line));
    expect(await readMemory()).toBe(`## Notes\n\n${MERGED}\n${O1}\n${O2}\n${P1}\n`);
  });

  it('fails the run when the clean call names an outsider note, after one retry, and changes nothing', async () => {
    const reachesOver = JSON.stringify({
      ops: [
        { op: 'keep', id: 'm1' },
        { op: 'keep', id: 'm2' },
        { op: 'shorten', id: 'm3', text: 'a visitor said the box' },
      ],
    });
    const model = scripted(reachesOver, reachesOver, OUTSIDER_PLAN);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('m3 is not one of the notes.');
    // Both attempts were the clean call; the outsider call was never made.
    expect(model.prompts).toHaveLength(2);
    expect(model.prompts[1]).toContain('m3 is not one of the notes.');
    expect(model.prompts[1]).not.toContain(words(O1));
    expect(await readMemory()).toBe(MEMORY);
    expect(await snapshots()).toEqual([]);
  });

  it('fails the whole run, clean merge included, when the outsider call names an unknown id', async () => {
    const unknown = JSON.stringify({
      ops: [
        { op: 'keep', id: 'm3' },
        { op: 'keep', id: 'm4' },
        { op: 'keep', id: 'm9' },
      ],
    });
    const model = scripted(CLEAN_PLAN, unknown, unknown);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('m9 is not one of the notes.');
    expect(model.prompts).toHaveLength(3);
    expect(await readMemory()).toBe(MEMORY);
    expect(await snapshots()).toEqual([]);
  });

  it('makes one call when every movable note is clean', async () => {
    await writeFile(memoryFile(), `## Notes\n\n${C1}\n${C2}\n${P1}\n`, 'utf8');
    const model = scripted(CLEAN_PLAN);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts).toHaveLength(1);
    expect(await readMemory()).toBe(`## Notes\n\n${MERGED}\n${P1}\n`);
  });

  it('makes one call when every movable note is outsider', async () => {
    await writeFile(memoryFile(), `## Notes\n\n${O1}\n${O2}\n`, 'utf8');
    const model = scripted(
      JSON.stringify({
        ops: [{ op: 'merge', ids: ['m1', 'm2'], text: 'a visitor asked about staging' }],
      })
    );
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts).toHaveLength(1);
    expect(model.prompts[0]).toContain('m1 [outside]');
    expect(await readMemory()).toContain(
      `- a visitor asked about staging (noted in #lobby, ${OUT}, 2026-12-03; noted in #lobby, ${OUT}, 2026-12-04)`
    );
  });

  it('makes no call and skips when no note may move', async () => {
    await writeFile(memoryFile(), `## Notes\n\n${P1}\n- keep replies short\n`, 'utf8');
    const model = scripted(CLEAN_PLAN);
    const run = await runMemoryTidy(agent, 'nightly', false, model);

    expect(run.outcome).toBe('skipped');
    expect(model.prompts).toHaveLength(0);
  });
});

describe('a plan that cannot be applied whole changes nothing (S5)', () => {
  it('fails the run, memory untouched, when the result would pass the limit', async () => {
    const filler = `- ${'the runbook covers the nightly deploy in detail '.repeat(140).trim()} (noted in #ops, 2026-12-05)`;
    const big = `## Notes\n\n${C1}\n${filler}\n`;
    await writeFile(memoryFile(), big, 'utf8');
    expect(big.length).toBeLessThan(MEMORY_MAX_CHARS);
    const longer = `builds take ten minutes on the main runner as of ${'December the first '.repeat(80).trim()}`;
    const model = scripted(
      JSON.stringify({
        ops: [
          { op: 'redate', id: 'm1', text: longer },
          { op: 'keep', id: 'm2' },
        ],
      })
    );

    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('over the limit');
    expect(model.prompts).toHaveLength(1);
    expect(await readMemory()).toBe(big);
    expect(await snapshots()).toEqual([]);
  });

  it('fails the run when one op names an id that is not a note, even if the rest is good', async () => {
    const plan = JSON.stringify({
      ops: [
        {
          op: 'merge',
          ids: ['m1', 'm2'],
          text: 'builds take about ten minutes on the main runner',
        },
        { op: 'keep', id: 'm7' },
      ],
    });
    const model = scripted(plan);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('m7 is not one of the notes.');
    expect(await readMemory()).toBe(MEMORY);
    expect(await snapshots()).toEqual([]);
  });
});
