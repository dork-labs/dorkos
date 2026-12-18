/**
 * DOR-5726: every workflow sets `DO_NOT_TRACK` for the whole run, and the check
 * that says so fails on a workflow that forgets.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setsDoNotTrack, workflowsMissingDoNotTrack } from '../ci/do-not-track.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const made: string[] = [];

function repoWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'dnt-'));
  made.push(root);
  mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  for (const [name, text] of Object.entries(files))
    writeFileSync(path.join(root, '.github', 'workflows', name), text);
  return root;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-ci-do-not-track', () => {
  it('passes on every workflow in this repo', () => {
    expect(workflowsMissingDoNotTrack(ROOT)).toEqual([]);
  });

  it('accepts the entry in a top-level env block, among other entries', () => {
    expect(setsDoNotTrack("name: x\nenv:\n  FOO: a\n  DO_NOT_TRACK: '1'\njobs:\n")).toBe(true);
  });

  it('fails a workflow with no env block', () => {
    expect(setsDoNotTrack('name: x\njobs:\n  a:\n    runs-on: ubuntu-latest\n')).toBe(false);
  });

  it('fails a workflow whose env block lacks the entry, or sets it off', () => {
    expect(setsDoNotTrack('env:\n  FOO: a\njobs:\n')).toBe(false);
    expect(setsDoNotTrack("env:\n  DO_NOT_TRACK: '0'\njobs:\n")).toBe(false);
  });

  it('does not count a job-level or step-level env', () => {
    const text = "jobs:\n  a:\n    env:\n      DO_NOT_TRACK: '1'\n";
    expect(setsDoNotTrack(text)).toBe(false);
    expect(setsDoNotTrack("env:\n  FOO: a\njobs:\n  a:\n  DO_NOT_TRACK: '1'\n")).toBe(false);
  });

  it('skips only a workflow that never runs DorkOS code', () => {
    const root = repoWith({
      'claude-code-review.yml': 'name: review\njobs:\n',
      'other.yml': 'name: other\njobs:\n',
    });
    expect(workflowsMissingDoNotTrack(root)).toEqual(['.github/workflows/other.yml']);
  });

  it('names the workflows that forget', () => {
    const root = repoWith({
      'good.yml': "env:\n  DO_NOT_TRACK: '1'\njobs:\n",
      'bad.yml': 'name: bad\njobs:\n',
    });
    expect(workflowsMissingDoNotTrack(root)).toEqual(['.github/workflows/bad.yml']);
  });
});
