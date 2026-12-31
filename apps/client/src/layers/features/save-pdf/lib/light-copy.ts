/**
 * A hidden frame holding a light copy of a doc or widget, ready to print.
 *
 * The frame has the app's styles but not its `.dark` class, so every colour
 * token resolves to its light value and nothing on screen changes.
 *
 * @module features/save-pdf/lib/light-copy
 */

/** A page's printable width in CSS pixels, so the copy wraps about the way it prints. */
const PAGE_WIDTH_PX = 716;

/** How long the copy must stay unchanged to count as drawn. */
const QUIET_MS = 400;

/** The longest wait. A copy still moving by then prints as it stands. */
const MAX_WAIT_MS = 8_000;

/** How often the copy is looked at while it draws. */
const POLL_MS = 50;

/**
 * White paper, no fixed height from the app shell, and code lines that wrap.
 *
 * Code prints as one plain block, without line numbers: a flex row that spans
 * pages comes out shorter than its lines, and the text after it prints on top.
 * Only on paper, so the code editor measures its own layout while it draws. The
 * doubled class names outrank the editor's own `!important` flex rules.
 */
const PRINT_CSS = `
:root { --background: 0 0% 100% !important; }
html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: hsl(var(--background)) !important; }
*, *::before, *::after { animation: none !important; transition: none !important; }
h1, h2, h3, h4 { break-after: avoid; }
svg, img { break-inside: avoid; }
@media print {
  pre, .cm-content, .cm-line { white-space: pre-wrap !important; overflow-wrap: anywhere !important; }
  :root .cm-editor.cm-editor, :root .cm-scroller.cm-scroller, .cm-content { display: block !important; min-width: 0 !important; overflow: visible !important; }
  .cm-gutters { display: none !important; }
  .cm-activeLine { background: transparent !important; }
}
`;

/** How much of the content is in the copy: none yet, some of it, or all. */
export type CopyProgress = 'none' | 'part' | 'whole';

/** A drawn copy, and the way to take it away again. */
export interface LightCopy {
  /** The hidden frame, in this document. */
  frame: HTMLIFrameElement;
  /** Whether all of the content is in it. False when the wait ran out first. */
  isWhole: boolean;
  /** Remove the frame and whatever drew into it. */
  dispose: () => void;
}

/** Draws into the copy's body. Returns what undoes it. */
export type DrawCopy = (body: HTMLElement) => (() => void) | void;

function copyStyles(target: Document): Promise<unknown> {
  const pending: Promise<unknown>[] = [];
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = target.importNode(node, true);
    if (node.tagName === 'LINK') {
      pending.push(
        new Promise((resolve) => {
          copy.addEventListener('load', resolve);
          copy.addEventListener('error', resolve);
        })
      );
    }
    target.head.append(copy);
  }
  const own = target.createElement('style');
  own.textContent = PRINT_CSS;
  target.head.append(own);
  return Promise.all(pending);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Wait until the copy has drawn and stopped changing.
 *
 * The frame grows to its content as it goes, because the code editor only draws
 * the lines that fit in the window it is in. The editor doesn't notice this
 * window growing (it listens to the one its nodes were made in), but it does
 * notice its own box changing, so the width moves a pixel until it has caught up.
 *
 * @returns Whether all of the content drew.
 */
async function settle(
  frame: HTMLIFrameElement,
  progressOf: (body: HTMLElement) => CopyProgress
): Promise<boolean> {
  const doc = frame.contentDocument!;
  let lastChange = Date.now();
  const watch = new MutationObserver(() => {
    lastChange = Date.now();
  });
  watch.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true });
  const deadline = Date.now() + MAX_WAIT_MS;
  let nudged = false;
  let loaded = false;
  try {
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      const height = doc.documentElement.scrollHeight;
      if (height > frame.clientHeight) {
        frame.style.height = `${height}px`;
        lastChange = Date.now();
      }
      loaded = [...doc.images].every((image) => image.complete) && doc.fonts?.status !== 'loading';
      const progress = progressOf(doc.body);
      if (progress === 'part' || nudged) {
        nudged = progress === 'part' && !nudged;
        frame.style.width = `${PAGE_WIDTH_PX - (nudged ? 1 : 0)}px`;
      }
      if (loaded && progress === 'whole' && Date.now() - lastChange >= QUIET_MS) return true;
    }
    const progress = progressOf(doc.body);
    if (progress === 'none') throw new Error('The copy to print never drew.');
    return loaded && progress === 'whole';
  } finally {
    watch.disconnect();
  }
}

/**
 * Draw a light copy in a hidden frame and wait until it is ready to print.
 *
 * @param draw - Draws into the frame's body.
 * @param progressOf - How much has drawn, for a copy that draws late.
 */
export async function drawLightCopy(
  draw: DrawCopy,
  progressOf: (body: HTMLElement) => CopyProgress = () => 'whole'
): Promise<LightCopy> {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.inert = true;
  // Off screen rather than `display: none`, which draws nothing at all.
  frame.style.cssText = `position:fixed;top:0;left:-20000px;width:${PAGE_WIDTH_PX}px;height:1200px;border:0;pointer-events:none`;
  document.body.append(frame);
  let undo: (() => void) | void;
  const dispose = () => {
    undo?.();
    frame.remove();
  };
  try {
    const doc = frame.contentDocument!;
    doc.documentElement.lang = document.documentElement.lang;
    doc.documentElement.className = document.documentElement.className;
    doc.documentElement.classList.remove('dark');
    doc.documentElement.classList.add('light');
    // The person's font size and family live on the root's own style.
    doc.documentElement.style.cssText = document.documentElement.style.cssText;
    doc.documentElement.style.colorScheme = 'light';
    // A web font's stylesheet can stall; the copy prints in the fallback font then.
    await Promise.race([copyStyles(doc), sleep(MAX_WAIT_MS)]);
    undo = draw(doc.body);
    const isWhole = await settle(frame, progressOf);
    return { frame, isWhole, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/**
 * Draw a still copy of something on screen, with what was typed into it.
 *
 * @param source - The element to copy.
 */
export function cloneInto(source: HTMLElement): DrawCopy {
  return (body) => {
    const copy = body.ownerDocument.importNode(source, true);
    // A clone carries a field's markup, not what a person has since put in it.
    const typed = source.querySelectorAll<HTMLInputElement>('input, textarea, select');
    copy.querySelectorAll<HTMLInputElement>('input, textarea, select').forEach((field, index) => {
      const from = typed[index]!;
      field.value = from.value;
      if (from.checked !== undefined) field.checked = from.checked;
    });
    // Off screen, an image that loads when scrolled to would never load.
    copy.querySelectorAll('img').forEach((image) => {
      image.loading = 'eager';
    });
    body.append(copy);
  };
}
