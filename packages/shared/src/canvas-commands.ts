/**
 * What a `control_ui` command does to a canvas: which verbs change one, and the
 * content each puts there.
 *
 * Both sides of the server read it. The space side writes the document, and the
 * computer side checks the file a command names before any canvas is touched, so
 * the two must read one command the same way.
 *
 * @module shared/canvas-commands
 */
import type { UiCanvasContent, UiCommand } from './schemas.js';
import { canvasContentForFile } from './viewer-registry.js';

/** The six `control_ui` verbs that change a canvas. Everything else is refused. */
export const CANVAS_VERBS = new Set<UiCommand['action']>([
  'open_canvas',
  'update_canvas',
  'close_canvas',
  'open_file',
  'open_diff',
  'browser_navigate',
]);

/**
 * The content a canvas verb carries, or `null` for one that names a document
 * instead.
 *
 * `open_file`, `open_diff` and `browser_navigate` are content in disguise: each
 * is one shape of `UiCanvasContent` with the fields spelled differently, and
 * turning them into it here is what lets one writer serve all six verbs.
 *
 * **`open_file` resolves its VIEWER here**, through the same shared function the
 * client's dispatcher calls. It used to resolve on the client alone, so once the
 * server started writing an agent's `open_file` the two disagreed: the agent's
 * `chart.png` became a bare `file` document that loads a PNG into a text editor,
 * and a person opening the same file wrote `{type:'image'}` — a different
 * `sourceKey`, so one file grew two tabs.
 *
 * @param command - The validated command.
 * @param viewerOverrides - Extension → viewer overrides from
 *   `workbench.defaultViewers`, so a person who told DorkOS to open CSVs
 *   differently gets that answer from the agent's opens too.
 * @returns The content to write, or `null`.
 */
export function canvasContentFor(
  command: UiCommand,
  viewerOverrides?: Record<string, string>
): UiCanvasContent | null {
  switch (command.action) {
    case 'open_canvas':
      return command.content ?? null;
    case 'update_canvas':
      return command.content;
    case 'open_file':
      return canvasContentForFile(command.sourcePath, viewerOverrides);
    case 'open_diff':
      return { type: 'diff', sourcePath: command.sourcePath };
    case 'browser_navigate':
      return { type: 'browser', url: command.url };
    default:
      return null;
  }
}
