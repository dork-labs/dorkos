/**
 * Drawing a doc into the hidden frame "Save as PDF" prints.
 *
 * A fresh drawing rather than a copy of the one on screen, because the code
 * editor only draws the lines near the reader. Its own React root, because it
 * lives in another document and outlives no click.
 *
 * @module features/canvas/ui/print/print-doc
 */
import { createRoot } from 'react-dom/client';
import { BlintzCanvas } from '../BlintzCanvas';

/**
 * Draw a doc, read-only and in the light theme.
 *
 * @param body - The hidden frame's body.
 * @param markdown - The doc's text.
 * @returns What takes the drawing away.
 */
export function drawDoc(body: HTMLElement, markdown: string): () => void {
  const root = createRoot(body.appendChild(body.ownerDocument.createElement('div')));
  root.render(<BlintzCanvas value={markdown} editable={false} theme="light" />);
  return () => root.unmount();
}

/**
 * How much of the doc the editor has put on the page.
 *
 * @param body - The hidden frame's body.
 */
export function docProgress(body: HTMLElement): 'none' | 'part' | 'whole' {
  if (!body.querySelector('.ProseMirror')?.hasChildNodes()) return 'none';
  // The code editor stands a blank gap in for the lines it left out.
  return body.querySelector('.cm-gap') ? 'part' : 'whole';
}
