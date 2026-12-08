/**
 * @vitest-environment node
 *
 * The launch facts are a label on the home (spec `space-computer-contract`
 * §5.5, W11 PR2; Security, 2026-12-03): nothing runs, picks a runtime, grants
 * a power or chooses a path because of them. The census holds every
 * production file to that: only the home's sync (which keeps the answers) and
 * startup (which wires them) import the module, and no production file
 * imports its accessor yet. T17c's `launchFacts` is the first reader; the PR
 * that adds it changes this census and says what acts on the value.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../../../scripts/lib/code-only.mjs';

/** Every production source file under the server's `src`, by its path from there. */
function productionFiles(src: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        found.push(path.relative(src, full));
      }
    }
  };
  walk(src);
  return found;
}

// It still reads every server file once, which a loaded CI runner can make slow.
describe('the launch facts census', { timeout: 30_000 }, () => {
  const src = path.resolve(import.meta.dirname, '../../../../..');
  const files = productionFiles(src);
  /** A module path naming the launch facts: an import, a re-export, `import()` or `require()`. */
  const fromModule = /['"][^'"]*\/launch-facts(?:\.js)?['"]/;
  /** A file's raw text, read once. */
  const raw = new Map<string, string>();
  const rawOf = (file: string): string => {
    let text = raw.get(file);
    if (text === undefined) {
      text = fs.readFileSync(path.join(src, file), 'utf8');
      raw.set(file, text);
    }
    return text;
  };
  /** A file's code with its comments blanked by the shared lexer; strings stay. */
  const lexed = new Map<string, string>();
  const code = (file: string): string => {
    const known = lexed.get(file);
    if (known !== undefined) return known;
    const { code: text, parseErrors } = lexWithoutComments(rawOf(file), file);
    expect(parseErrors, file).toBe(0);
    lexed.set(file, text);
    return text;
  };
  /**
   * The files whose code matches `pattern`. Only a file whose raw text
   * matches is lexed: blanking comments can only take a match away, never add
   * one, so the answer is the same as lexing every file, and far faster.
   */
  const codeMatches = (pattern: RegExp) =>
    files.filter((file) => pattern.test(rawOf(file)) && pattern.test(code(file)));

  it('is imported only by the home’s sync and by startup', () => {
    expect(files.length).toBeGreaterThan(100);
    const importers = codeMatches(fromModule);
    expect(importers.sort()).toEqual([
      'services/core/hub-relay/agent-sync/agent-sync.ts',
      'startup/space-computers.ts',
    ]);
  });

  it('has no production reader of launchFactsOf yet', () => {
    const readers = codeMatches(/\blaunchFactsOf\b/).filter(
      (file) => !file.endsWith('agent-sync/launch-facts.ts')
    );
    expect(readers).toEqual([]);
  });

  it('is handed by startup to the sync alone: made, installed, given to AgentSync, nothing else', () => {
    const startup = code('startup/space-computers.ts');
    const body = startup.slice(startup.indexOf('export async function startSpaceComputers'));
    expect(body).toMatch(/const launch = new LaunchReports\(/);
    expect(body).toMatch(/installLaunchFacts\(launch\)/);
    expect(body).toMatch(/new AgentSync\(\{ \.\.\.ports, launch \}\)/);
    // Those three, and no fourth use that could hand it to another service.
    expect(body.match(/\blaunch\b/g)).toHaveLength(3);
  });

  it('is kept by the sync and installed by startup, never read by either', () => {
    // The sync only records and forgets; startup only installs.
    expect(code('services/core/hub-relay/agent-sync/agent-sync.ts')).not.toMatch(/launch\??\.of\(/);
    expect(code('startup/space-computers.ts')).not.toMatch(/launch\??\.of\(|launchFactsOf\(/);
  });
});
