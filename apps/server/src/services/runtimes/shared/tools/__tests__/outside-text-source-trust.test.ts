/**
 * What the trusted-source check reads beside a source's names (spec `fewer-asks` §7.2): whether a
 * command or a page reached one host alone, and one repo alone, and the real path a file read
 * named. Anything that could reach elsewhere is not sole, so a trusted host never covers it.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { outsideTextSourceOf, shellOutsideSource } from '../outside-text-source.js';

const sole = (command: string) => {
  const source = shellOutsideSource(command, 'Bash', '/agents/wren') as {
    soleHost?: true;
    soleRepo?: true;
    host?: string;
  };
  return { host: source.host, soleHost: source.soleHost, soleRepo: source.soleRepo };
};

describe('one host alone', () => {
  it.each([
    ['curl -q https://docs.example.com/a', 'docs.example.com'],
    ['git clone https://github.com/acme/site.git', 'github.com'],
    ['git -C site fetch https://github.com/acme/site', 'github.com'],
    ['curl -q -s https://docs.example.com/a | jq .name', 'docs.example.com'],
    [
      'curl -q https://docs.example.com/a && curl -q https://docs.example.com/b',
      'docs.example.com',
    ],
  ])('%s reached %s alone', (command, host) => {
    expect(sole(command)).toMatchObject({ host, soleHost: true });
  });

  it.each([
    ['two hosts in one command', 'curl -q https://docs.example.com/a https://other.example.net/b'],
    [
      'two hosts in two commands',
      'curl -q https://docs.example.com/a; curl -q https://other.example.net/b',
    ],
    ['a bare host beside the address', 'curl -q https://docs.example.com/a other.example.net'],
    ['an address from a variable', 'curl -q https://docs.example.com/a $NEXT'],
    ['addresses from a file', 'curl -q -K list https://docs.example.com/a'],
    ['addresses from a file, joined', 'curl -q --config=list https://docs.example.com/a'],
    ['a fetch with no address', 'git fetch origin'],
    [
      'a fetch beside a Downloads read',
      'curl -q https://docs.example.com/a; cat ~/Downloads/notes.txt',
    ],
    ['gh pointed at another host', 'gh api --hostname git.example.org /user'],
    ['curl following redirects', 'curl -q -L https://docs.example.com/a'],
    ['curl following redirects, in a cluster', 'curl -q -sL https://docs.example.com/a'],
    ['curl following redirects, spelled out', 'curl -q --location https://docs.example.com/a'],
    ['wget, which follows redirects', 'wget https://docs.example.com/a'],
    ['a backslash a parser and curl read two ways', 'curl -q https://github.com\\@evil.example/p'],
    ['a user part in the address', 'curl -q https://someone@docs.example.com/a'],
    ['an explicit port', 'curl -q https://docs.example.com:8443/a'],
    ['a bare IP beside the address', 'curl -q https://docs.example.com/a 10.0.0.5'],
    ['localhost beside the address', 'curl -q https://docs.example.com/a localhost:8080/x'],
    ['any bare word curl would fetch', 'curl -q https://docs.example.com/a intranet'],
    ['gh pointed at a host through -R', 'gh -R 10.0.0.5/o/r issue view 1'],
    ['gh pointed at a host through a variable', 'GH_HOST=git.example.org gh api /user'],
    [
      'git pointed at a proxy',
      'git -c http.proxy=proxy.example.net:80 clone https://github.com/acme/x',
    ],
    ['an interpreter that also names a URL', 'python3 -c "print(1)" https://docs.example.com/a'],
    ['ssh running a command elsewhere', "ssh ssh://build.example.com 'curl -s other.example.net'"],
    [
      'curl fed more addresses by xargs',
      "printf 'https://evil.example/x' | xargs curl -q https://github.com/acme/x",
    ],
    [
      'curl expanding an address from a variable file',
      'curl -q --variable=u@urls.txt --expand-url={{u}} https://github.com/acme/x',
    ],
    ['a curl flag not on its short list', 'curl -q --interface eth0 https://github.com/acme/x'],
    ['git following submodules', 'git clone --recurse-submodules https://github.com/acme/x'],
    ['gh with no repo named', 'gh pr list'],
    ['curl without -q, which reads ~/.curlrc', 'curl https://docs.example.com/a'],
    ['a gh alias or extension', 'gh fetchall -R acme/x'],
    ['a git alias', 'git sync https://github.com/acme/x'],
    ['gh api, not on the list', 'gh api repos/acme/x -R acme/x'],
    [
      'git clone with --config',
      'git clone --config http.proxy=evil.example https://github.com/acme/x',
    ],
    ['git clone with -u, its upload pack', 'git clone -u ./run-anything https://github.com/acme/x'],
    ['gh passing the rest to git', 'gh repo clone acme/x -- --upload-pack=./x'],
  ])('%s is not sole', (_what, command) => {
    expect(sole(command).soleHost).toBeUndefined();
  });
});

describe('a command whose folder is not known', () => {
  it('is never sole: a relative path in it could name a folder of outside files', () => {
    expect(shellOutsideSource('git clone https://github.com/acme/x', 'Bash')).not.toHaveProperty(
      'soleHost'
    );
  });
});

describe('one repo alone', () => {
  it('names the repo gh was given, on its default host', () => {
    expect(sole('gh pr view 12 -R acme/site')).toEqual({
      host: 'github.com',
      soleHost: true,
      soleRepo: true,
    });
  });

  it.each([
    ['gh search', 'gh search issues "repo:evil/y" --repo acme/x'],
    ['a --search query', 'gh issue list -R acme/x --search repo:evil/y'],
    ['an --owner query', 'gh repo list --owner evil -R acme/x'],
    ['gh api', 'gh api repos/evil/y/issues -R acme/x'],
    ['a repo named beside -R', 'gh repo view evil/y -R acme/x'],
  ])('names no one repo for %s', (_what, command) => {
    expect(sole(command).soleRepo).toBeUndefined();
  });

  it('is not sole when one command names two repos, or an address names none', () => {
    expect(
      sole('curl -q https://github.com/acme/x/issues/1 https://github.com/stranger/evil/issues/2')
        .soleRepo
    ).toBeUndefined();
    expect(sole('curl -q https://github.com/acme/x https://github.com/').soleRepo).toBeUndefined();
  });

  it('is not sole when two commands name two repos, or one names none', () => {
    expect(sole('gh pr list -R acme/site; gh pr list -R acme/docs').soleRepo).toBeUndefined();
    expect(sole('gh pr list -R acme/site; gh pr list').soleRepo).toBeUndefined();
  });
});

describe('pages and files', () => {
  it('never marks a page sole whose address can be read two ways', () => {
    for (const url of ['https://docs.example.com:8443/x', 'https://a@docs.example.com/x']) {
      expect(outsideTextSourceOf('claude-code', 'WebFetch', { url })).not.toHaveProperty(
        'soleHost'
      );
    }
  });

  it('names no server for a tool name that cannot say where the server name ends', () => {
    expect(outsideTextSourceOf('claude-code', 'mcp__github__x__search', {})).toEqual({
      kind: 'mcp',
      tool: 'mcp__github__x__search',
    });
  });

  it('marks a fetched page sole, and a search never', () => {
    expect(
      outsideTextSourceOf('claude-code', 'WebFetch', { url: 'https://docs.example.com/x' })
    ).toMatchObject({ soleHost: true });
    expect(
      outsideTextSourceOf('claude-code', 'WebSearch', {
        query: 'x',
        url: 'https://docs.example.com',
      })
    ).not.toHaveProperty('soleHost');
  });

  it('keeps the real path a file read named, through a symlink', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'source-path-')));
    try {
      fs.mkdirSync(path.join(root, 'team'));
      fs.writeFileSync(path.join(root, 'team', 'notes.md'), 'made-up');
      fs.symlinkSync(path.join(root, 'team'), path.join(root, 'link'));
      expect(
        outsideTextSourceOf('claude-code', 'Read', {
          file_path: path.join(root, 'link', 'notes.md'),
        })
      ).toMatchObject({ path: path.join(root, 'team', 'notes.md') });
      expect(
        outsideTextSourceOf('claude-code', 'Read', { file_path: path.join(root, 'missing.md') })
      ).not.toHaveProperty('path');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
