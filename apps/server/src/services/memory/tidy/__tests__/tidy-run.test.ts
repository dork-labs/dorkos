/**
 * One memory tidy end to end (DOR-4308): a fake model proposes, DorkOS checks
 * and writes. Real files in a temp folder; history under a temp `DORK_HOME`.
 * No model is ever called: `model` is the injected one-shot.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listMemorySnapshots } from '@dorkos/memory';
import { listTidyRuns, markTidyRunUndone, runMemoryTidy, type TidyModel } from '../tidy-run.js';
import { memoryHistoryDir } from '../tidy-requests.js';

const M1 = '- builds take ten minutes on the main runner (noted in #ops, 2026-12-01)';
const M2 = '- builds are about ten minutes (noted in #eng, 2026-12-02)';
const M3 = '- the operator ships on Fridays (noted in a direct chat, 2026-12-03)';
const M4 = '- release notes go to the changelog folder (noted in #ops, 2026-12-04)';
const MEMORY = `## Notes\n\n${M1}\n${M2}\n${M3}\n${M4}\n`;
const MERGED =
  '- builds take about ten minutes on the main runner (noted in #ops, 2026-12-01; noted in #eng, 2026-12-02)';
const INBOX =
  '---\nname: inbox\ndescription: "waiting"\n---\n- the staging box restarts at noon (noted in a direct chat, 2026-12-05)\n';

const GOOD = JSON.stringify({
  ops: [
    { op: 'merge', ids: ['m1', 'm2'], text: 'builds take about ten minutes on the main runner' },
    { op: 'keep', id: 'm3' },
    { op: 'keep', id: 'm4' },
  ],
});
/** Names m1 twice and leaves m2 out: two rule breaks. */
const BAD = JSON.stringify({
  ops: [
    { op: 'keep', id: 'm1' },
    { op: 'keep', id: 'm1' },
    { op: 'keep', id: 'm3' },
    { op: 'keep', id: 'm4' },
  ],
});

let root: string;
let agent: { id: string; path: string };
const memoryFile = () => path.join(agent.path, '.dork', 'MEMORY.md');
const inboxFile = () => path.join(agent.path, '.dork', 'memory', 'inbox.md');
const readMemory = () => readFile(memoryFile(), 'utf8');

/** A model that answers each call with the next of `answers`, recording the prompts. */
function scripted(...answers: string[]): TidyModel & { prompts: string[] } {
  const prompts: string[] = [];
  const model = async (req: { prompt: string }) => {
    prompts.push(req.prompt);
    return { text: answers[Math.min(prompts.length - 1, answers.length - 1)]! };
  };
  return Object.assign(model, { prompts });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-tidy-run-'));
  agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren') };
  await mkdir(path.join(agent.path, '.dork'), { recursive: true });
  await writeFile(memoryFile(), MEMORY, 'utf8');
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('runMemoryTidy', () => {
  it('merges two notes, keeping both stamps, and records the run and a snapshot', async () => {
    const run = await runMemoryTidy(agent, 'manual', false, scripted(GOOD));

    expect(run).toMatchObject({ outcome: 'tidied', undoable: true, trigger: 'manual' });
    expect(run.summary).toContain('2 merged');
    expect(await readMemory()).toBe(`## Notes\n\n${MERGED}\n${M3}\n${M4}\n`);
    const history = memoryHistoryDir(agent.path);
    const [snapshot] = await listMemorySnapshots(history);
    expect(snapshot).toMatchObject({ id: run.snapshotId, reason: 'tidy-manual' });
    expect(snapshot!.wrote).toContain('MEMORY.md');
    expect(await listTidyRuns(agent.path)).toEqual([run]);
  });

  it('fails a plan that breaks the rules twice, leaving memory byte for byte', async () => {
    const model = scripted(BAD);
    const run = await runMemoryTidy(agent, 'nightly', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('broke the rules twice');
    expect(model.prompts).toHaveLength(2);
    expect(await readMemory()).toBe(MEMORY);
    expect(await listMemorySnapshots(memoryHistoryDir(agent.path))).toEqual([]);
  });

  it('retries a bad plan once with what was wrong, then applies a good one', async () => {
    const model = scripted(BAD, GOOD);
    const run = await runMemoryTidy(agent, 'high-water', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts[0]).not.toContain('Your last plan broke these rules');
    expect(model.prompts[1]).toContain('Your last plan broke these rules');
    expect(model.prompts[1]).toContain('m1 is named more than once.');
    expect(model.prompts[1]).toContain('m2 is not named by any operation.');
    expect(await readMemory()).toContain(MERGED);
  });

  it('reads prose around the plan as no plan, and retries', async () => {
    const model = scripted('Sure, here you go!', GOOD);
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts[1]).toContain('The answer was not one JSON plan.');
  });

  // `mark` as the model may write it back: the character itself, or its JSON escape.
  it.each([
    ['the character', '\u200b'],
    ['its escape', '\\u200b'],
  ])('saves a plain @ when the model copies the mark before it as %s', async (_name, mark) => {
    await writeFile(
      memoryFile(),
      [
        '## Notes\n',
        '- ask ana@example.com about builds (noted in #ops, 2026-12-01)',
        '- ana@example.com knows builds (noted in #ops, 2026-12-01)',
        // One character longer than the plan's text, so the mark must go before lengths compare.
        '- the plan is in @docs/a.md.. (noted in #ops, 2026-12-01)',
        '- yesterday @acme/kit shipped (noted in #ops, 2026-12-01)',
        '- release steps are long (noted in #ops, 2026-12-01)\n',
      ].join('\n')
    );
    const plan = JSON.stringify({
      ops: [
        { op: 'merge', ids: ['m1', 'm2'], text: 'ana@example.com knows builds' },
        { op: 'shorten', id: 'm3', text: 'the plan is in @docs/a.md.' },
        { op: 'redate', id: 'm4', text: 'on 2026-11-30 @acme/kit shipped' },
        { op: 'move', id: 'm5', note: 'release-steps', description: 'Steps @ana keeps' },
      ],
    }).replaceAll('@', `${mark}@`);
    const run = await runMemoryTidy(agent, 'manual', false, scripted(plan));

    expect(run.outcome, run.summary).toBe('tidied');
    expect(await readMemory()).toBe(
      [
        '## Notes\n',
        '- ana@example.com knows builds (noted in #ops, 2026-12-01)',
        '- the plan is in @docs/a.md. (noted in #ops, 2026-12-01)',
        '- on 2026-11-30 @acme/kit shipped (noted in #ops, 2026-12-01)\n',
      ].join('\n')
    );
    const moved = path.join(agent.path, '.dork', 'memory', 'release-steps.md');
    expect(await readFile(moved, 'utf8')).toContain('Steps @ana keeps');
  });

  it.each([
    ['the mark away from an @', 'builds\u200b take ten minutes'],
    ['two marks before an @', 'ask \u200b\u200b@ana about builds'],
    ['another hidden character before an @', 'ask \u202e@ana about builds'],
  ])('still refuses %s', async (_name, text) => {
    const plan = {
      ops: [{ op: 'merge', ids: ['m1', 'm2'], text }, ...JSON.parse(GOOD).ops.slice(1)],
    };
    const run = await runMemoryTidy(agent, 'manual', false, scripted(JSON.stringify(plan)));

    expect(run.outcome).toBe('failed');
    expect(run.summary).toContain('characters nobody can see');
    expect(await readMemory()).toBe(MEMORY);
  });

  it('in a dry run, keeps the proposal and writes nothing', async () => {
    const run = await runMemoryTidy(agent, 'nightly', true, scripted(GOOD));

    expect(run).toMatchObject({ outcome: 'proposed', undoable: false });
    expect(await readMemory()).toBe(MEMORY);
    const proposal = path.join(memoryHistoryDir(agent.path), 'proposals', run.id, 'MEMORY.md');
    expect(await readFile(proposal, 'utf8')).toContain(MERGED);
    expect(await listMemorySnapshots(memoryHistoryDir(agent.path))).toEqual([]);
  });

  it('keeps only the newest 14 dry-run proposals', async () => {
    const proposals = path.join(memoryHistoryDir(agent.path), 'proposals');
    for (let n = 10; n < 25; n += 1) {
      await mkdir(path.join(proposals, `00000${n}-aaaaaa`), { recursive: true });
    }
    const run = await runMemoryTidy(agent, 'nightly', true, scripted(GOOD));

    const kept = await readdir(proposals);
    expect(kept).toHaveLength(14);
    expect(kept).toContain(run.id);
    expect(kept).not.toContain('0000010-aaaaaa');
  });

  it('folds inbox notes in and removes the inbox', async () => {
    await mkdir(path.dirname(inboxFile()), { recursive: true });
    await writeFile(inboxFile(), INBOX, 'utf8');
    const plan = JSON.parse(GOOD) as { ops: unknown[] };
    plan.ops.push({ op: 'keep', id: 'i1' });
    const model = scripted(JSON.stringify(plan));

    const run = await runMemoryTidy(agent, 'high-water', false, model);

    expect(run.outcome).toBe('tidied');
    expect(model.prompts[0]).toContain('i1: the staging box restarts at noon');
    expect((await readMemory()).trimEnd().split('\n').at(-1)).toBe(
      '- the staging box restarts at noon (noted in a direct chat, 2026-12-05)'
    );
    expect(await readdir(path.dirname(inboxFile()))).not.toContain('inbox.md');
  });

  it('fails, writing nothing, when memory changes while the model is thinking', async () => {
    const edited = `${MEMORY}- a note saved mid-tidy (noted in a direct chat, 2026-12-06)\n`;
    const model: TidyModel = async () => {
      await writeFile(memoryFile(), edited, 'utf8');
      return { text: GOOD };
    };
    const run = await runMemoryTidy(agent, 'manual', false, model);

    expect(run).toMatchObject({ outcome: 'failed', undoable: false });
    expect(run.summary).toContain('changed while it was being tidied');
    expect(await readMemory()).toBe(edited);
    // The snapshot taken before the refused commit is dropped, not left in the ring.
    expect(await listMemorySnapshots(memoryHistoryDir(agent.path))).toEqual([]);
  });

  it('records a tidy that wrote as tidied, even when its run cannot be listed', async () => {
    // A folder where the run list goes, so every append fails.
    await mkdir(path.join(memoryHistoryDir(agent.path), 'runs.jsonl'), { recursive: true });
    const run = await runMemoryTidy(agent, 'manual', false, scripted(GOOD));

    expect(run).toMatchObject({ outcome: 'tidied', undoable: true });
    expect(await readMemory()).toContain(MERGED);
  });

  it('records a credits refusal from the model call as skipped, not failed', async () => {
    const model: TidyModel = async () => {
      throw Object.assign(new Error('This agent runs on DorkOS credits, so it is skipped.'), {
        name: 'OneShotError',
        code: 'credits-skipped',
      });
    };
    const run = await runMemoryTidy(agent, 'nightly', false, model);

    expect(run).toMatchObject({ outcome: 'skipped', undoable: false });
    expect(await readMemory()).toBe(MEMORY);
  });

  it('keeps a note in memory when the notes file it would move to is full', async () => {
    const runbook = path.join(agent.path, '.dork', 'memory', 'runbook.md');
    const full = `---\nname: runbook\ndescription: "Runbook"\n---\n${'y'.repeat(31_950)}\n`;
    await mkdir(path.dirname(runbook), { recursive: true });
    await writeFile(runbook, full, 'utf8');
    const plan = JSON.stringify({
      ops: [
        {
          op: 'merge',
          ids: ['m1', 'm2'],
          text: 'builds take about ten minutes on the main runner',
        },
        { op: 'keep', id: 'm3' },
        { op: 'move', id: 'm4', note: 'runbook' },
      ],
    });
    const run = await runMemoryTidy(agent, 'manual', false, scripted(plan));

    expect(run.outcome).toBe('tidied');
    expect(await readMemory()).toBe(`## Notes\n\n${MERGED}\n${M3}\n${M4}\n`);
    expect(await readFile(runbook, 'utf8')).toBe(full);
  });

  it('skips an agent with no memory file, without asking the model', async () => {
    await rm(memoryFile());
    const model = scripted(GOOD);
    const run = await runMemoryTidy(agent, 'nightly', false, model);

    expect(run.outcome).toBe('skipped');
    expect(model.prompts).toHaveLength(0);
  });

  it('skips memory whose every note a person wrote by hand', async () => {
    await writeFile(memoryFile(), '## Notes\n\n- never touch billing\n- keep replies short\n');
    const model = scripted(GOOD);

    expect((await runMemoryTidy(agent, 'nightly', false, model)).outcome).toBe('skipped');
    expect(model.prompts).toHaveLength(0);
  });
});

describe('markTidyRunUndone', () => {
  it('marks only that run undone and no longer undoable, keeping the rest', async () => {
    const first = await runMemoryTidy(agent, 'manual', false, scripted(GOOD));
    // Three notes are left after the merge; a dry run that keeps them all.
    const keepAll = JSON.stringify({ ops: ['m1', 'm2', 'm3'].map((id) => ({ op: 'keep', id })) });
    const second = await runMemoryTidy(agent, 'manual', true, scripted(keepAll));

    await markTidyRunUndone(agent.path, first.id);

    const runs = await listTidyRuns(agent.path);
    expect(runs.map((run) => run.id)).toEqual([second.id, first.id]);
    expect(runs[1]).toMatchObject({ outcome: 'undone', undoable: false });
    expect(runs[0]).toMatchObject({ outcome: 'skipped' });
  });
});
