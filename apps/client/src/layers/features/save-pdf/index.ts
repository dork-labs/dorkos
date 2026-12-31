/**
 * "Save as PDF…" for what is open in the right panel (desktop app only).
 *
 * The desktop shell prints one `<iframe>` of the window. A mini app or a page
 * already is one. A doc or a widget is drawn again in a hidden frame first, in
 * the light theme, so a dark app still saves dark text on white.
 *
 * @module features/save-pdf
 */
export { SavePdfMenuItem } from './ui/SavePdfMenuItem';
export { useSavePdfTarget } from './model/use-save-pdf-target';
export type { SavePdfTarget } from './lib/save-pdf';
