/**
 * A browser refusal reaches a person only as a fixed sentence from the closed
 * table (`local-browser-refusals.ts`), on the mount and on the hand routes alike.
 * A refusal whose words are built from a template (a page's title, a site) must
 * answer a fixed sentence, never its own words.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { logger } from '../../lib/logger.js';
import {
  BROWSER_CONTROL_ERRORS,
  browserAnswer,
  browserRefusalSentence,
} from '../../services/core/runtime-doors/local-browser/local-browser-refusals.js';
import { LocalBrowserError } from '../../services/session/local-browser/service.js';

const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every non-test `.ts` file under a folder. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sources(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

describe('browser refusals in a problem’s detail', () => {
  it('builds no refusal’s words from a template unless the route replaces them', () => {
    const construction = /new LocalBrowserError\(\s*'([a-z_]+)',\s*([^,)]+)/g;
    const templated = new Set<string>();
    for (const file of sources(SERVER_SRC)) {
      for (const match of readFileSync(file, 'utf8').matchAll(construction)) {
        const words = match[2]!;
        if (words.includes('`') || /\.message\b|String\(/.test(words)) templated.add(match[1]!);
      }
    }
    expect(templated.size).toBeGreaterThan(0);
    for (const reason of templated) {
      const words = 'A page’s own words';
      expect(browserRefusalSentence(new LocalBrowserError(reason, words))).not.toBe(words);
    }
  });
});

describe('the sentence a person reads for a browser refusal', () => {
  it.each([
    [
      'browser_download',
      'raw installer output',
      'Couldn’t download the browser. Check your connection and try again.',
    ],
    [
      'browser_storage',
      'Free some space, then open the browser again.',
      'Free some space, then open the browser again.',
    ],
    [
      'browser_storage',
      'Check folder permissions, then open the browser again.',
      'Check folder permissions, then open the browser again.',
    ],
    [
      'browser_storage',
      '/private/install/path: secret process output',
      'Couldn’t save the browser. Check free space and folder permissions.',
    ],
    ['cancelled', 'raw cancellation error', 'Browser setup stopped. Open it again to continue.'],
    [
      'busy',
      'The browser is still closing. Wait before opening it again.',
      'The browser is still closing. Wait, then try again.',
    ],
    ['busy', 'private busy details', 'Browser is busy. Wait a moment.'],
    [
      'busy',
      'Restart DorkOS to finish closing this browser.',
      'Restart DorkOS to finish closing this browser.',
    ],
    ['some_new_refusal', 'internal words', 'Couldn’t reach the browser. Try again.'],
  ])('words %s (%s) safely', (code, message, sentence) => {
    expect(browserRefusalSentence(new LocalBrowserError(code, message))).toBe(sentence);
  });
});

describe('a browser refusal on the capability mount', () => {
  const says = Object.values(BROWSER_CONTROL_ERRORS).flatMap((error) =>
    Object.entries(error?.says ?? {})
  );

  it.each([
    ['load_failed', 'Example Shop didn’t load. Read the page again.'],
    ['signing_in', 'Finish signing in first.'],
    ['signing_in', 'Words no table holds.'],
    ['profiles_folder_changed', 'Something else.'],
    ['unsupported', 'Open DorkOS on a computer with a display.'],
    ['some_new_refusal', 'internal words'],
  ])(
    'answers %s (%s) with a declared sentence, the one the hand routes send',
    async (code, message) => {
      const refusal = new LocalBrowserError(code, message);
      const thrown = await browserAnswer(
        'local-browser.navigate',
        () => {
          throw refusal;
        },
        (error) => (error instanceof LocalBrowserError ? error : undefined)
      ).catch((error: { payload: { code: string } }) => error);
      const declared = says.find(([tool]) => tool === thrown.payload.code)?.[1];
      expect(declared?.detail).toBe(browserRefusalSentence(refusal));
    }
  );
});

describe('a failure that is no browser refusal', () => {
  it('logs the door and the error’s class, never a page’s address', async () => {
    const levels = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined)
    );
    try {
      const address = 'https://shop.example/reset?token=made-up-secret';
      const error = new TypeError(`page.goto: Navigation to "${address}" is interrupted`);
      const thrown = await browserAnswer('local-browser.step_history', () => {
        throw error;
      }).catch((refused: Error) => refused);
      const [log] = levels;
      expect(log!.mock.calls).toEqual([
        [expect.any(String), { id: 'local-browser.step_history', error: 'TypeError' }],
      ]);
      // `inspect` reads an Error's message and stack too, which JSON would drop.
      const said = inspect([levels.map((spy) => spy.mock.calls), thrown], { depth: null });
      expect(said).not.toContain('shop.example');
      expect(said).not.toContain('made-up-secret');
    } finally {
      for (const spy of levels) spy.mockRestore();
    }
  });
});
