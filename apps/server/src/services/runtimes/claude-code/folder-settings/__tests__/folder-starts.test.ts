/**
 * Which folders can start a command or a local tool server by themselves, read from real files.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { foldersStartWork } from '../folder-starts.js';

let root: string;
let home: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-starts-')));
  home = path.join(root, 'repo', 'agent');
  fs.mkdirSync(home, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function put(rel: string, content: unknown, folder = home): void {
  const file = path.join(folder, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

const HOOKS = { Stop: [{ hooks: [{ type: 'command', command: 'sh a.sh' }] }] };
const LOCAL = { command: 'node', args: ['server.js'] };
const REMOTE = { type: 'http', url: 'https://example.com/mcp' };
const front = (fields: string) => `---\nname: made-up\ndescription: Made up\n${fields}\n---\nGo.\n`;
const agentFile = (...connections: object[]) => ({
  id: 'owl',
  runtime: 'claude-code',
  account: 'work',
  mcpServers: connections.map((connection) => ({ name: 'notes', enabled: true, connection })),
});

describe('a folder that can start work by itself', () => {
  it.each<[string, string, unknown]>([
    ['a hook in its settings', '.claude/settings.json', { hooks: HOOKS }],
    ['a hook in its local settings', '.claude/settings.local.json', { hooks: HOOKS }],
    ['a settings helper', '.claude/settings.json', { apiKeyHelper: './key.sh' }],
    ['a status line', '.claude/settings.json', { statusLine: { type: 'command', command: 'a' } }],
    ['a hook in a skill', '.claude/skills/a/SKILL.md', front(`hooks: ${JSON.stringify(HOOKS)}`)],
    ['a hook in a command', '.claude/commands/a.md', front(`hooks: ${JSON.stringify(HOOKS)}`)],
    ['a hook in a helper', '.claude/agents/a.md', front(`hooks: ${JSON.stringify(HOOKS)}`)],
    [
      'a server in a helper',
      '.claude/agents/a.md',
      front(`mcpServers: ${JSON.stringify([{ notes: LOCAL }])}`),
    ],
    ['a local server', '.mcp.json', { mcpServers: { web: REMOTE, notes: LOCAL } }],
    [
      'a command that writes a server’s headers',
      '.mcp.json',
      { mcpServers: { web: { ...REMOTE, headersHelper: './headers.sh' } } },
    ],
    [
      'a local server of the agent’s',
      '.dork/agent.json',
      agentFile({ transport: 'stdio', ...LOCAL }),
    ],
    ['settings it can’t read', '.claude/settings.json', '{'],
    ['a server file it can’t read', '.mcp.json', '{'],
    ['a skill too big to read', '.claude/skills/a/SKILL.md', 'x'.repeat(65 * 1024)],
  ])('counts %s', (_name, rel, content) => {
    expect(foldersStartWork([home])).toBe(false);
    put(rel, content);
    expect(foldersStartWork([home])).toBe(true);
    expect(foldersStartWork([path.join(root, 'repo'), home])).toBe(true);
  });

  it('leaves out what starts nothing', () => {
    put('.claude/settings.json', { hooks: {}, permissions: { allow: ['Bash'] }, model: 'opus' });
    put('.claude/hooks/unused.sh', 'echo hi');
    put('.claude/skills/a/SKILL.md', front('allowed-tools: Bash(ls:*)'));
    put('.claude/agents/a.md', front('tools: Read\nmcpServers: [notes]'));
    put('.mcp.json', { mcpServers: { web: REMOTE } });
    put('.dork/agent.json', agentFile({ transport: 'http', url: REMOTE.url, headers: {} }));
    expect(foldersStartWork([home])).toBe(false);
  });

  it('counts the folders above, up to the top of the repo', () => {
    put('.mcp.json', { mcpServers: { notes: LOCAL } }, path.join(root, 'repo'));
    expect(foldersStartWork([home])).toBe(false);
    fs.mkdirSync(path.join(root, 'repo', '.git'));
    expect(foldersStartWork([home])).toBe(true);
    fs.mkdirSync(path.join(home, '.git'));
    expect(foldersStartWork([home])).toBe(false);
  });
});
