/**
 * An HTML page an agent puts on a room's canvas by local path is copied into
 * the room, so every member sees it render (DOR-5748). Before, the path was
 * stored as-is and each viewer's window looked for it in their own folder,
 * which showed every member "Couldn't load this preview".
 *
 * Over a real filesystem, like the picture tests beside it.
 *
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { UiCommand } from '@dorkos/shared/schemas';
import { isRoomCanvasMediaUrl } from '@dorkos/shared/canvas-media-url';
import { initBoundary } from '../../../../lib/boundary.js';
import { findRoomCanvasMedia, roomPageHeaders, shareCanvasMedia } from '../room-canvas-media.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';

registerClaudeCodeFacts();

const ROOM = '01ROOMCANVASPAGE0000000000';
const PAGE = '<!doctype html><title>Status</title><p>45% done</p>';

let root: string;
let anaCwd: string;
let kaiCwd: string;
let roomsDir: string;
let table: { id: string; src: string | null }[];

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dorkos-canvas-page-')));
  anaCwd = path.join(root, 'agents', 'ana');
  kaiCwd = path.join(root, 'agents', 'kai');
  roomsDir = path.join(root, 'rooms');
  await fs.mkdir(anaCwd, { recursive: true });
  await fs.mkdir(kaiCwd, { recursive: true });
  await fs.mkdir(roomsDir, { recursive: true });
  await fs.writeFile(path.join(anaCwd, 'status.html'), PAGE);
  await fs.writeFile(path.join(kaiCwd, 'private.html'), PAGE);
  await initBoundary(root);
  table = [];
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** Share as Ana, from her own folder or her own copy of the room's files. */
function share(command: UiCommand, ownCopy: string | null = null): Promise<UiCommand> {
  return shareCanvasMedia({
    roomId: ROOM,
    authorId: 'author-ana',
    command,
    cwd: anaCwd,
    ownCopy: async () => ownCopy,
    roomsDir,
    maxFileSize: () => 1024 * 1024,
    documents: () => table,
  });
}

/** The page address a command ended up with. */
function urlOf(command: UiCommand): string {
  return (command as { content: { url: string } }).content.url;
}

describe('a page on a room canvas', () => {
  it('copies a browser_navigate to a local .html file into the room, titled by its real name', async () => {
    const shared = await share({
      action: 'browser_navigate',
      url: path.join(anaCwd, 'status.html'),
      target: { roomId: ROOM },
    });
    expect(shared).toMatchObject({
      action: 'open_canvas',
      content: { type: 'browser', title: 'status.html' },
      target: { roomId: ROOM },
    });
    expect(isRoomCanvasMediaUrl(urlOf(shared), ROOM)).toBe(true);
    expect(urlOf(shared)).toMatch(/\.html$/);
    const name = urlOf(shared).split('/').pop()!;
    const copied = await fs.readFile(path.join(roomsDir, ROOM, 'canvas-media', name), 'utf8');
    expect(copied).toBe(PAGE);
  });

  it('reads a file: URL and a file in the agent’s own copy of the room’s files', async () => {
    const copy = path.join(roomsDir, ROOM, 'worktrees', 'ana-abc');
    await fs.mkdir(copy, { recursive: true });
    await fs.writeFile(path.join(copy, 'board.htm'), PAGE);
    const shared = await share(
      { action: 'browser_navigate', url: pathToFileURL(path.join(copy, 'board.htm')).href },
      copy
    );
    expect(isRoomCanvasMediaUrl(urlOf(shared), ROOM)).toBe(true);
  });

  it('copies a browser or url document too, keeping the title the agent gave', async () => {
    const shared = await share({
      action: 'open_canvas',
      content: { type: 'url', url: 'status.html', title: 'Board' },
    });
    expect(shared).toMatchObject({ content: { type: 'browser', title: 'Board' } });
    expect(isRoomCanvasMediaUrl(urlOf(shared), ROOM)).toBe(true);
  });

  it('turns a re-rendered page at the same path into an update of its tab', async () => {
    const command: UiCommand = { action: 'browser_navigate', url: 'status.html' };
    const first = await share(command);
    table = [{ id: 'doc-board', src: urlOf(first) }];
    await fs.writeFile(path.join(anaCwd, 'status.html'), `${PAGE}<p>50% done</p>`);
    const second = await share(command);
    expect(second).toMatchObject({ action: 'update_canvas', documentId: 'doc-board' });
    expect(urlOf(second)).not.toBe(urlOf(first));
  });

  it('refuses another member’s page and copies nothing', async () => {
    await expect(
      share({ action: 'browser_navigate', url: path.join(kaiCwd, 'private.html') })
    ).rejects.toMatchObject({ code: 'ATTACHMENT_PATH_REFUSED' });
    await expect(fs.stat(path.join(roomsDir, ROOM, 'canvas-media'))).rejects.toThrow();
  });

  it('refuses a local file that is not a page, naming what works', async () => {
    await fs.writeFile(path.join(anaCwd, 'notes.txt'), 'hi');
    await expect(share({ action: 'browser_navigate', url: 'notes.txt' })).rejects.toMatchObject({
      code: 'ATTACHMENT_UNREADABLE',
      message: expect.stringContaining('.html'),
    });
  });

  it('leaves web addresses, dev servers, blank pages and this room’s copies alone', async () => {
    const unchanged: UiCommand[] = [
      { action: 'browser_navigate', url: 'https://example.test/board' },
      { action: 'browser_navigate', url: 'http://localhost:5173/' },
      { action: 'browser_navigate', url: 'about:blank' },
      // The owner's own published page: never copied, so other members never get it.
      { action: 'open_canvas', content: { type: 'browser', url: '/api/pages/pg_own/view' } },
      {
        action: 'open_canvas',
        content: {
          type: 'browser',
          url: `/api/rooms/${ROOM}/canvas/media/${'c'.repeat(16)}-${'d'.repeat(64)}.html`,
        },
      },
    ];
    for (const command of unchanged) {
      expect(await share(command)).toBe(command);
    }
  });

  it('serves the copy as HTML, and only a copy', async () => {
    const shared = await share({ action: 'browser_navigate', url: 'status.html' });
    const found = await findRoomCanvasMedia(roomsDir, ROOM, urlOf(shared).split('/').pop()!);
    expect(found?.contentType).toBe('text/html; charset=utf-8');
    expect(await findRoomCanvasMedia(roomsDir, ROOM, 'status.html')).toBeNull();
  });
});

describe('roomPageHeaders', () => {
  it('runs the page in an opaque-origin sandbox that cannot reach the app', () => {
    const csp = roomPageHeaders(['https://app.fixture.test'])['Content-Security-Policy']!;
    const directives = csp.split('; ');
    const sandbox = directives.find((d) => d.startsWith('sandbox'))!;
    expect(sandbox).toContain('allow-scripts');
    // Without this token the document has an opaque origin: no app cookies, no
    // storage, no `/api` as the person looking at it.
    expect(sandbox).not.toContain('allow-same-origin');
    expect(sandbox).not.toContain('allow-top-navigation');
    expect(directives).toContain("connect-src 'none'");
    expect(directives).toContain("form-action 'none'");
    expect(directives).toContain("frame-ancestors 'self' https://app.fixture.test");
  });
});
