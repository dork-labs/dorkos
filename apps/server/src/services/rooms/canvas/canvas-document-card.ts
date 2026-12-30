/**
 * What an approval card shows for a document that waits for a person's yes before it goes on a
 * room's canvas, or before it replaces one that is there. Only the person reads the detail
 * (`PEOPLE_ONLY_DETAIL` in `approvals/approval-card.ts`), the rule a held message has
 * (`service/message-card.ts`): name a new action that uses this there.
 *
 * @module services/rooms/canvas/canvas-document-card
 */
import { revealHiddenApprovalText } from '@dorkos/shared/approval-schemas';
import type { CanvasDocument, UpdateCanvasDocumentRequest } from '@dorkos/shared/room-schemas';
import type { UiCanvasContent } from '@dorkos/shared/schemas';
import type { CardDetail } from '../../core/capabilities/approval-card/tier-decision.js';
import { canvasTitle, getRoomService } from '../index.js';
import { shownWhole } from '../service/message-card.js';

/** Each kind of document, in a person's words. */
const KINDS: Record<UiCanvasContent['type'], string> = {
  url: 'web page',
  browser: 'web page',
  markdown: 'text',
  json: 'data',
  image: 'image',
  pdf: 'PDF',
  widget: 'widget',
  mcp_app: 'app',
  file: 'file',
  diff: 'changes to a file',
  model3d: '3D model',
  audio: 'audio',
  video: 'video',
  csv: 'table',
};

/** What the card reads off either call: a call to open has every field but the last two. */
type CanvasWrite = UpdateCanvasDocumentRequest & {
  roomId: string;
  documentId?: string;
  channel?: { routes: readonly unknown[] };
};

/** A value on one line, so a title or a path can't pass for a line of the card's own. */
const quoted = (value: string) => JSON.stringify(revealHiddenApprovalText(value));

/** The kinds whose stored bytes a person can't read as text. A table is text, so it isn't one. */
const UNREADABLE = new Set<UiCanvasContent['type']>(['image', 'pdf', 'model3d', 'audio', 'video']);

/**
 * Where a document's bytes come from. Unreadable ones stored inside the document show as their type
 * and size; anything that could be read, an SVG drawing included, shows whole.
 */
function sourceOf(type: UiCanvasContent['type'], src: string): string {
  const stored = /^data:([a-z0-9]+\/[a-z0-9.+-]+);base64,([a-z0-9+/]*)={0,2}$/i.exec(src);
  if (!stored || !UNREADABLE.has(type) || /^text\/|xml|json/i.test(stored[1]!)) return quoted(src);
  const bytes = Math.floor((stored[2]!.length * 3) / 4);
  const size = bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`;
  return `data inside the document (${stored[1]}, ${size})`;
}

/** A document's own words, or where they come from: the last thing on the card. */
function shownBy(content: UiCanvasContent): string {
  switch (content.type) {
    case 'markdown':
      return `${content.sourcePath ? `File: ${quoted(content.sourcePath)}\n` : ''}Text:\n\n${content.content}`;
    case 'json':
      return `Data:\n\n${JSON.stringify(content.data, null, 2)}`;
    case 'widget':
      return `Widget:\n\n${JSON.stringify(content.definition, null, 2)}`;
    case 'url':
    case 'browser':
      return `Address: ${quoted(content.url)}`;
    case 'mcp_app':
      return `Server: ${quoted(content.serverName)}\nAddress: ${quoted(content.uri)}`;
    case 'file':
    case 'diff':
      return `File: ${quoted(content.sourcePath)}`;
    case 'image':
      return `${content.alt ? `Description: ${quoted(content.alt)}\n` : ''}From: ${sourceOf(content.type, content.src)}`;
    default:
      return `From: ${sourceOf(content.type, content.src)}`;
  }
}

/** A document already on the canvas, by the title and kind it has now. */
const named = (now: CanvasDocument) => `${quoted(now.title)} (${KINDS[now.content.type]})`;

/** The document a change would reach. */
function documentNow(roomId: string, documentId: string): string {
  try {
    const now = getRoomService().canvas.get(roomId, documentId);
    if (!now) return 'a document that isn’t on this canvas';
    return named(now);
  } catch {
    // A card that can't name it still asks, and says so.
    return 'a document DorkOS couldn’t look up';
  }
}

/** The document an open would refresh, `null` for a new one, or `'unknown'` when the lookup fails. */
function replacedByOpen(
  roomId: string,
  content: UiCanvasContent
): CanvasDocument | null | 'unknown' {
  try {
    return getRoomService().canvas.get(roomId, content);
  } catch {
    return 'unknown';
  }
}

/** What DorkOS knows first, then the title, then everything the document would show. */
function wholeDocument(input: unknown): CardDetail {
  const { roomId, documentId, content, pinned, activate, channel } = input as CanvasWrite;
  const lines: string[] = [];
  const replaced = documentId === undefined && content ? replacedByOpen(roomId, content) : null;
  if (replaced === 'unknown') lines.push('May replace a document: DorkOS couldn’t check');
  else if (replaced) lines.push(`Replaces: ${named(replaced)}`);
  if (documentId !== undefined) {
    lines.push(`${content ? 'Replaces' : 'Changes'}: ${documentNow(roomId, documentId)}`);
  }
  // An open that refreshes a document leaves its pin and its routes as they are.
  const refreshes = replaced !== null && replaced !== 'unknown';
  if (pinned !== undefined && !refreshes) lines.push(pinned ? 'Pins it' : 'Unpins it');
  if (activate === true) lines.push('Moves it to the front');
  if (channel && !refreshes) {
    lines.push(`Routes it asks for: ${channel.routes.length} (off until allowed)`);
  }
  if (content) {
    lines.push(`Kind: ${KINDS[content.type]}`);
    lines.push(`Title: ${quoted(canvasTitle(content))}`);
    lines.push(shownBy(content));
  }
  const whole = lines.join('\n');
  const text = shownWhole(whole, 'document');
  return text === whole ? text : { text, whole };
}

/**
 * The card fields of a document going on a room's canvas: the room by its name, and in the detail
 * alone what would be shown, whole. Agents and the audit log read the sentence, which names only
 * the room.
 */
export const canvasDocumentCard = {
  approvalDisplayFields: ['roomId'],
  approvalSubject: { field: 'roomId', kind: 'room' as const },
  approvalViewDetail: wholeDocument,
};
