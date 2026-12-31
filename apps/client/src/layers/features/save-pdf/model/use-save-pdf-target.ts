import type { UiCanvasContent } from '@dorkos/shared/types';
import { useAppStore } from '@/layers/shared/model';
import { canSavePdf, type SavePdfTarget } from '../lib/save-pdf';

/** The document kinds that print well. Every other kind has its own file to save. */
const PRINTABLE: ReadonlySet<UiCanvasContent['type']> = new Set([
  'markdown',
  'widget',
  'url',
  'browser',
  'mcp_app',
]);

/** The tab on screen, as the right panel knows it. */
export interface SavePdfView {
  /** The tab's title, which becomes the file name. */
  title: string;
  /** The open document's id, when the tab is one. */
  documentId?: string;
  /** Whether the tab is a mini app's. */
  isMiniApp?: boolean;
}

/**
 * What "Save as PDF…" would save right now, or `null` when it is not offered:
 * in a browser, on an empty canvas, or on a tab that isn't a doc, page or app.
 *
 * @param view - The tab on screen, or `null` when there is none.
 */
export function useSavePdfTarget(view: SavePdfView | null): SavePdfTarget | null {
  const documentId = view?.documentId;
  const content = useAppStore((s) => {
    if (documentId === undefined) return undefined;
    const roomId = s.roomCanvasLiveRoomId;
    const documents = roomId ? s.roomCanvasDocuments[roomId] : s.openDocuments;
    return documents?.find((doc) => doc.id === documentId)?.content;
  });

  // A chat's own doc saves as it is typed; a room's waits for the person.
  const isEditing = useAppStore((s) =>
    s.roomCanvasLiveRoomId && documentId !== undefined
      ? s.roomCanvasEditing[s.roomCanvasLiveRoomId] === documentId
      : false
  );

  if (!view || !canSavePdf()) return null;
  if (view.isMiniApp) return { title: view.title };
  if (!content || !PRINTABLE.has(content.type)) return null;
  return content.type === 'markdown'
    ? { title: view.title, markdown: content.content, isEditing }
    : { title: view.title };
}
