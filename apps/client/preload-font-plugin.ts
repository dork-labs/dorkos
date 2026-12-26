/** The file that draws ordinary Latin text in the default font. The other scripts load when used. */
const FONT_FILE = 'inter-latin-wght-normal.woff2';

/**
 * The plugin's shape, written out rather than imported from `vite`: the web
 * build runs Vite 6 and the desktop renderer Vite 7, and each accepts this
 * object while neither accepts the other's `Plugin` type.
 */
interface PreloadFontPlugin {
  name: string;
  transformIndexHtml: {
    order: 'post';
    handler(
      html: string,
      context: { bundle?: Record<string, { type: string; fileName: string; names?: string[] }> }
    ): { tag: string; attrs: Record<string, string>; injectTo: 'head' }[];
  };
}

/**
 * Ask for the default font with the page. Otherwise a browser learns of it only
 * once the stylesheet is in and text is laid out, and every line drawn before
 * then can wrap again when the font lands. The built file's name carries a hash,
 * so the link is written at build time; the dev server needs none.
 */
export function preloadFontPlugin(): PreloadFontPlugin {
  return {
    name: 'dorkos:preload-font',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        if (!bundle) return [];
        const font = Object.values(bundle).find(
          ({ type, names }) => type === 'asset' && names?.includes(FONT_FILE)
        );
        if (!font) throw new Error(`The build has no ${FONT_FILE} to preload.`);
        return [
          {
            tag: 'link',
            // A font is always fetched without credentials, so a preload that
            // doesn't say `crossorigin` is thrown away and fetched again.
            attrs: {
              rel: 'preload',
              as: 'font',
              type: 'font/woff2',
              href: `/${font.fileName}`,
              crossorigin: '',
            },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}
