/**
 * Whose change a file's new version is, over real files and a real table: which running chats could
 * have made it, work that outlives its turn, and what is never recorded as a change.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { isDorkosTool } from '../../../runtimes/shared/tools/record-tool-use.js';
import { AgentFileVersions } from '../agent-file-versions.js';
import { AgentFileWatch, type AgentFileChange } from '../agent-file-watch.js';

let root: string;
let now: number;
let marked: Set<string>;
let ceilingOf: (chat: string) => unknown;
let changes: AgentFileChange[];
/** Each agent's id, and the folder it is registered at. */
let agents: Record<string, string>;
let versions: AgentFileVersions;
let watch: AgentFileWatch;
let startWatch: () => AgentFileWatch;

const at = (agent: string, name = '.dork/HEARTBEAT.md') => path.join(root, agent, name);
const event = (type: string, data: object) => ({ type, data }) as unknown as StreamEvent;
const carries = () => (versions.current('juno', 'HEARTBEAT.md')?.marks.length ?? 0) > 0;
const open = (chat: string, agent = 'juno') => {
  const home = path.join(root, agent);
  return watch.openTurn(chat, { home, runtime: 'claude-code', cwd: home });
};
type Turn = ReturnType<typeof open>;

/** One tool call: begun with its whole input, and finished by the function it returns. */
function call(turn: Turn, toolName: string, input: object = { command: 'made-up' }) {
  const toolCallId = crypto.randomUUID();
  const data = { toolCallId, toolName, input: JSON.stringify(input) };
  turn.event(event('tool_call_start', { toolCallId, toolName, status: 'running' }));
  turn.event(event('tool_call_end', { ...data, status: 'running' }));
  return (status = 'complete') => turn.event(event('tool_result', { ...data, status }));
}
/** Write the file inside one call of this turn. */
function edits(turn: Turn, text: string, toolName = 'Bash', input?: object) {
  const finish = call(turn, toolName, input);
  fs.writeFileSync(at('juno'), text);
  finish();
}
const EDIT = { file_path: '.dork/HEARTBEAT.md', old_string: 'a', new_string: 'b' };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-file-watch-')));
  for (const agent of ['juno', 'milo'])
    fs.mkdirSync(path.join(root, agent, '.dork'), { recursive: true });
  fs.writeFileSync(at('juno'), 'one');
  now = Date.now();
  marked = new Set(['marked-chat']);
  ceilingOf = (chat) => chat;
  changes = [];
  agents = { juno: 'juno', milo: 'milo' };
  versions = new AgentFileVersions(createTestDb());
  startWatch = () =>
    new AgentFileWatch({
      versions,
      agents: () =>
        Object.entries(agents).map(([id, at]) => ({ id, name: id, home: path.join(root, at) })),
      markOf: (id) =>
        marked.has(id) ? { ceilingJson: JSON.stringify(ceilingOf(id)), sessionId: id } : undefined,
      shipped: (_file, text) => text === 'template',
      isDorkosTool,
      record: (change) => String(changes.push(change)),
      now: () => now,
    });
  watch = startWatch();
  watch.look();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('takes the first look as a baseline, not a change', () => {
  expect(changes).toEqual([]);
});

it('records a file that appears later as a change', () => {
  fs.writeFileSync(at('milo'), 'new');
  watch.look();
  expect(changes.at(-1)).toMatchObject({ changedBy: 'unknown', change: 'first' });
});

it('leaves a clean file-tool edit unmarked while a marked chat of the same agent is running', () => {
  call(open('marked-chat'), 'Bash');
  const clean = open('clean-chat');
  const finish = call(clean, 'Edit', EDIT);
  fs.writeFileSync(at('juno'), 'two');
  // Another chat's tool finishes between the write and its result.
  watch.look();
  finish();
  expect(changes).toHaveLength(1);
  expect(changes[0]!.editors.map((editor) => editor.sessionId)).toEqual(['clean-chat']);
  expect(carries()).toBe(false);
});

it('marks a marked chat’s own file-tool edit, whichever others run', () => {
  call(open('clean-chat'), 'Bash');
  edits(open('marked-chat'), 'two', 'Edit', EDIT);
  expect(changes[0]!.editors.map((editor) => editor.sessionId)).toEqual(['marked-chat']);
  expect(carries()).toBe(true);
});

it('does not take a file-tool edit that failed for the change', () => {
  const shell = call(open('marked-chat'), 'Bash');
  const finish = call(open('clean-chat'), 'Edit', EDIT);
  fs.writeFileSync(at('juno'), 'two');
  finish('error');
  shell();
  expect(changes[0]!.editors.map((editor) => editor.sessionId)).toEqual(['marked-chat']);
});

it('carries a mark when either of two running shell commands could have made the change', () => {
  call(open('marked-chat', 'milo'), 'Bash');
  edits(open('clean-chat'), 'two');
  expect(changes.at(-1)!.editors[0]!.sessionId).toBe('marked-chat');
  expect(carries()).toBe(true);
});

it.each([
  ['nothing', undefined, undefined],
  ['a read', 'Read', { file_path: '.dork/HEARTBEAT.md' }],
  ['a question to a person', 'AskUserQuestion', {}],
  ['an edit of another file', 'Edit', { file_path: 'src/a.ts' }],
  ['a DorkOS tool', 'mcp__dorkos__chat_read', {}],
])('does not count a marked chat that is running %s', (_what, toolName, input) => {
  const turn = open('marked-chat');
  if (toolName) call(turn, toolName, input);
  edits(open('clean-chat'), 'two');
  expect(changes.at(-1)!.editors.map((editor) => editor.sessionId)).toEqual(['clean-chat']);
  expect(carries()).toBe(false);
});

describe('background work', () => {
  const start = () => {
    const turn = open('marked-chat');
    turn.event(event('background_task_started', { taskId: 't1' }));
    turn.end();
    marked.clear();
  };
  const change = () => {
    fs.writeFileSync(at('juno'), 'two');
    watch.look();
  };

  it.each([
    ['while it may still run', 1_000, true],
    ['once its time is up', 7 * 60 * 60_000, false],
  ])('counts for a turn that ended: %s', (_when, later, carried) => {
    start();
    now += later;
    watch.look();
    change();
    expect(carries()).toBe(carried);
  });

  it('counts through its chat’s next turn, until it is reported done', () => {
    start();
    const next = open('marked-chat');
    fs.writeFileSync(at('juno'), 'two');
    next.event(event('background_task_done', { taskId: 't1' }));
    expect(carries()).toBe(true);
    versions.clear('juno', 'HEARTBEAT.md', versions.current('juno', 'HEARTBEAT.md')!.contentHash);
    fs.writeFileSync(at('juno'), 'three');
    watch.look();
    expect(changes.at(-1)).toMatchObject({ changedBy: 'unknown', editors: [] });
    expect(carries()).toBe(false);
  });
});

describe('going back to an earlier version', () => {
  it('is unmarked again for an earlier unmarked version', () => {
    edits(open('clean-chat'), 'two');
    for (const text of ['two', 'one']) {
      edits(open('marked-chat'), `${text}, marked`);
      expect(carries()).toBe(true);
      fs.writeFileSync(at('juno'), text);
      watch.look();
      expect(carries()).toBe(false);
    }
  });

  it('keeps it for a version nobody could be named for, until a person clears that', () => {
    fs.writeFileSync(at('juno'), 'two');
    watch.look();
    expect(changes.at(-1)).toMatchObject({ changedBy: 'unknown' });
    const back = () => {
      const turn = open('marked-chat');
      edits(turn, `marked ${changes.length}`);
      turn.end();
      fs.writeFileSync(at('juno'), 'two');
      watch.look();
    };
    back();
    expect(carries()).toBe(true);
    versions.clear('juno', 'HEARTBEAT.md', versions.current('juno', 'HEARTBEAT.md')!.contentHash);
    back();
    expect(carries()).toBe(false);
  });
});

it('keeps when a mark first came in, and its chat, through later edits', () => {
  edits(open('marked-chat'), 'two');
  const [first] = versions.current('juno', 'HEARTBEAT.md')!.marks;
  edits(open('marked-chat'), 'three');
  expect(first).toMatchObject({ sessionId: 'marked-chat', at: expect.any(String) });
  expect(versions.current('juno', 'HEARTBEAT.md')!.marks).toEqual([first]);
});

describe('changes by many chats', () => {
  const chats = Array.from({ length: 25 }, (_, i) => `chat-${i}`);
  const marksAfterAll = () => {
    marked = new Set(chats);
    for (const chat of chats) {
      const turn = open(chat);
      edits(turn, `by ${chat}`);
      turn.end();
    }
    return versions.current('juno', 'HEARTBEAT.md')!.marks;
  };

  it('keep the same mark once, with the first chat that brought it', () => {
    ceilingOf = () => [{ carriedTrusted: true }];
    expect(marksAfterAll()).toMatchObject([{ sessionId: 'chat-0' }]);
  });

  it('keep every teammate’s chain when there are too many marks to list', () => {
    ceilingOf = (chat) => [{ asks: 'never', teammate: [{ roomId: 'room-ops', authorId: chat }] }];
    const marks = marksAfterAll();
    const stored = marks.map((mark) => mark.ceilingJson).join();
    expect(marks.length).toBeLessThan(chats.length);
    expect(stored).toContain('carriedOutsider');
    for (const chat of chats) expect(stored).toContain(`"${chat}"`);
  });
});

it('keeps a deleted file’s mark for the version that follows it', () => {
  const turn = open('marked-chat');
  edits(turn, 'two');
  turn.end();
  fs.rmSync(at('juno'));
  watch.look();
  fs.writeFileSync(at('juno'), 'three');
  watch.look();
  expect(carries()).toBe(true);
});

it('starts DorkOS’s own template unmarked', () => {
  edits(open('marked-chat'), 'template');
  expect(changes.at(-1)).toMatchObject({ changedBy: 'dorkos' });
  expect(carries()).toBe(false);
});

it('counts a shell command whatever its exit status', () => {
  const finish = call(open('marked-chat'), 'Bash');
  fs.writeFileSync(at('juno'), 'two');
  finish('error');
  expect(changes[0]!.editors.map((editor) => editor.sessionId)).toEqual(['marked-chat']);
  expect(carries()).toBe(true);
});

describe('a file last written before the last look', () => {
  const other = () => path.join(root, 'juno', 'notes.md');
  /** A marked chat writes a file elsewhere in one call; the call returned puts it in place. */
  const putInPlace = (place: () => void) => {
    const turn = open('marked-chat');
    const write = call(turn, 'Bash');
    fs.writeFileSync(other(), 'two');
    write();
    now = Date.now() + 5_000;
    call(open('clean-chat'), 'Bash')();
    const finish = call(turn, 'Bash');
    place();
    finish();
  };

  it('is the change of each chat that ran a tool since that look', () => {
    putInPlace(() => {
      fs.rmSync(at('juno'));
      fs.symlinkSync(other(), at('juno'));
    });
    expect(changes.at(-1)!.editors.map((editor) => editor.sessionId)).toEqual(['marked-chat']);
    expect(carries()).toBe(true);
  });

  it('is judged the same when its whole folder is put in place', () => {
    const folder = path.dirname(at('juno'));
    putInPlace(() => {
      fs.mkdirSync(`${folder}-next`);
      fs.renameSync(other(), path.join(`${folder}-next`, 'HEARTBEAT.md'));
      fs.renameSync(folder, `${folder}-before`);
      fs.renameSync(`${folder}-next`, folder);
    });
    expect(carries()).toBe(true);
  });
});

describe('a shell command beside a file tool', () => {
  it('keeps the change it made before the file tool began', () => {
    const shell = call(open('marked-chat'), 'Bash');
    const clean = open('clean-chat');
    fs.writeFileSync(at('juno'), 'two');
    edits(clean, 'three', 'Edit', EDIT);
    shell();
    expect(changes.map((change) => change.editors[0]!.sessionId)).toEqual([
      'marked-chat',
      'clean-chat',
    ]);
    expect(carries()).toBe(true);
  });

  it('is named for the change it made after the file tool finished', () => {
    const shell = call(open('marked-chat'), 'Bash');
    edits(open('clean-chat'), 'two', 'Edit', EDIT);
    expect(carries()).toBe(false);
    fs.writeFileSync(at('juno'), 'three');
    shell();
    expect(changes.at(-1)!.editors.map((editor) => editor.sessionId)).toEqual(['marked-chat']);
    expect(carries()).toBe(true);
  });
});

describe('an agent registered again', () => {
  const marks = (id: string) => versions.current(id, 'HEARTBEAT.md')!.marks.length;

  it('goes on from its folder’s version under a new id, and back under the old one', () => {
    edits(open('marked-chat'), 'two');
    agents = { again: 'juno' };
    watch.look();
    expect(marks('again')).toBe(1);
    versions.clear('again', 'HEARTBEAT.md', versions.current('again', 'HEARTBEAT.md')!.contentHash);
    edits(open('clean-chat'), 'three');
    agents = { juno: 'juno' };
    watch.look();
    expect(versions.current('juno', 'HEARTBEAT.md')!.contentHash).toBe(
      versions.current('again', 'HEARTBEAT.md')!.contentHash
    );
    edits(open('clean-chat'), 'four');
    agents = { again: 'juno' };
    watch.look();
    expect(marks('again')).toBe(1);
  });

  it('keeps a person’s clearing under a new id', () => {
    edits(open('marked-chat'), 'two');
    versions.clear('juno', 'HEARTBEAT.md', versions.current('juno', 'HEARTBEAT.md')!.contentHash);
    agents = { again: 'juno' };
    watch.look();
    expect(marks('again')).toBe(0);
  });

  it('goes back to an older text of its folder with what that text carried', () => {
    edits(open('marked-chat'), 'two');
    edits(open('clean-chat'), 'one');
    expect(carries()).toBe(false);
    agents = { again: 'juno' };
    fs.writeFileSync(at('juno'), 'two');
    watch.look();
    expect(marks('again')).toBe(1);
  });

  it('keeps its history when its folder moves', () => {
    edits(open('marked-chat'), 'two');
    fs.renameSync(path.join(root, 'juno'), path.join(root, 'moved'));
    agents = { juno: 'moved' };
    fs.writeFileSync(at('moved'), 'three');
    watch.look();
    expect(versions.current('juno', 'HEARTBEAT.md')!.marks).toContainEqual(
      expect.objectContaining({ sessionId: 'marked-chat' })
    );
  });
});

it.each([
  ['marked-chat', 1],
  ['clean-chat', 0],
])('counts the chat that registers an agent as its first version’s editor: %s', (chat, count) => {
  fs.mkdirSync(path.join(root, 'nova', '.dork'), { recursive: true });
  fs.writeFileSync(at('nova'), 'first');
  agents = { ...agents, nova: 'nova' };
  watch.arrived('nova', { kind: 'agent', sessionId: chat, agentPath: undefined });
  expect(versions.current('nova', 'HEARTBEAT.md')!.marks).toHaveLength(count);
});

describe('an agent that turns up with nobody asking for it', () => {
  const held = (id: string) => versions.current(id, 'HEARTBEAT.md')!.marks.length > 0;
  /** A folder with a file in it, registered with no person or chat behind it. */
  const turnsUp = (id: string, text = 'first') => {
    fs.mkdirSync(path.join(root, id, '.dork'), { recursive: true });
    fs.writeFileSync(at(id), text);
    agents = { ...agents, [id]: id };
    watch.arrived(id, undefined);
  };

  it('starts marked once a turn has run, and unmarked before that on a first start', () => {
    turnsUp('nova');
    expect(held('nova')).toBe(false);
    open('clean-chat').end();
    turnsUp('otto');
    expect(held('otto')).toBe(true);
    turnsUp('pia', 'template');
    expect(held('pia')).toBe(false);
  });

  it('is an arrival after it was removed, to the same folder too', () => {
    open('clean-chat').end();
    watch.left('juno');
    fs.writeFileSync(at('juno'), 'two');
    watch.arrived('juno', undefined);
    expect(held('juno')).toBe(true);
  });

  it('is one when it came while DorkOS was off, unlike an edit made then', () => {
    fs.writeFileSync(at('juno'), 'two');
    fs.mkdirSync(path.join(root, 'nova', '.dork'), { recursive: true });
    fs.writeFileSync(at('nova'), 'first');
    agents = { ...agents, nova: 'nova' };
    watch = startWatch();
    watch.look();
    expect([held('juno'), held('nova')]).toEqual([false, true]);
  });

  it.skipIf(process.getuid?.() === 0)('is still one when its file is first read later', () => {
    open('clean-chat').end();
    fs.mkdirSync(path.join(root, 'nova', '.dork'), { recursive: true });
    fs.writeFileSync(at('nova'), 'first', { mode: 0o000 });
    agents = { ...agents, nova: 'nova' };
    watch.arrived('nova', undefined);
    expect(versions.current('nova', 'HEARTBEAT.md')).toBeUndefined();
    fs.chmodSync(at('nova'), 0o600);
    watch.look();
    expect(held('nova')).toBe(true);
  });
});
