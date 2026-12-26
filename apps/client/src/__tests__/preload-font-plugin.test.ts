/**
 * The page asks for the default font by itself, so the font doesn't wait for the stylesheet.
 *
 * @module __tests__/preload-font-plugin
 */
import { describe, expect, it } from 'vitest';
import { preloadFontPlugin } from '../../preload-font-plugin';

const { handler } = preloadFontPlugin().transformIndexHtml;
const asset = (fileName: string, name: string) => ({
  [fileName]: { type: 'asset', fileName, names: [name] },
});

describe('the font preload', () => {
  it('asks for the Latin file alone, from the root, the way a font is fetched', () => {
    const tags = handler('', {
      bundle: {
        ...asset('assets/inter-greek-wght-normal-A1.woff2', 'inter-greek-wght-normal.woff2'),
        ...asset('assets/inter-latin-wght-normal-B2.woff2', 'inter-latin-wght-normal.woff2'),
      },
    });
    expect(tags).toEqual([
      expect.objectContaining({
        tag: 'link',
        attrs: {
          rel: 'preload',
          as: 'font',
          type: 'font/woff2',
          href: '/assets/inter-latin-wght-normal-B2.woff2',
          crossorigin: '',
        },
      }),
    ]);
  });

  it('fails a build that no longer ships that file, and leaves the dev server alone', () => {
    expect(() => handler('', { bundle: {} })).toThrow(/inter-latin-wght-normal/);
    expect(handler('', {})).toEqual([]);
  });
});
