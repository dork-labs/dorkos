/**
 * A canvas open of one of the install's own published pages (project
 * canvas-html): a page that refuses framing becomes a `browser` document at its
 * stable app address when the install owns it, and stays `EMBED_REFUSED` when it
 * does not. The app address itself is never taken for a local file.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCommand } from '@dorkos/shared/schemas';

import { canvasContentRefusal, canvasPlacementRefusal } from '../canvas-file-access.js';
import type { FramingProbe } from '../../../../lib/embed-check.js';
import { setOwnPageResolver } from '../../../../lib/own-page-resolver.js';

const OWN_LINK = 'https://k3y9.dork.page/';
const refusesAll: FramingProbe = async () => ({ 'x-frame-options': 'DENY' });
const allowsAll: FramingProbe = async () => ({});
const FOLDERS = { cwd: '/made-up/agents/juniper' };

afterEach(() => setOwnPageResolver(undefined));

/** The install owns one page, at {@link OWN_LINK}'s origin. */
function ownsOnePage(): void {
  setOwnPageResolver(async (url) =>
    new URL(url).origin === new URL(OWN_LINK).origin ? { pageId: 'pg_q3' } : null
  );
}

describe('a page that refuses framing', () => {
  it('opens the install’s own page by its app address, titled by the link’s host', async () => {
    ownsOnePage();
    const command: UiCommand = { action: 'browser_navigate', url: `${OWN_LINK}slides` };
    expect(await canvasPlacementRefusal(command, FOLDERS, refusesAll)).toEqual({
      code: 'OWN_PAGE',
      command: {
        action: 'open_canvas',
        content: { type: 'browser', url: '/api/pages/pg_q3/view', title: 'k3y9.dork.page' },
      },
    });
  });

  it('keeps an open_canvas’s other fields, and turns a url document into a browser one', async () => {
    ownsOnePage();
    const command: UiCommand = {
      action: 'open_canvas',
      preferredWidth: 50,
      content: { type: 'url', url: OWN_LINK },
    };
    const answer = await canvasPlacementRefusal(command, FOLDERS, refusesAll);
    expect(answer).toEqual({
      code: 'OWN_PAGE',
      command: {
        action: 'open_canvas',
        preferredWidth: 50,
        content: { type: 'browser', url: '/api/pages/pg_q3/view', title: 'k3y9.dork.page' },
      },
    });
  });

  it('keeps the other room a browser_navigate targets, titled by the link’s host', async () => {
    ownsOnePage();
    const room = { ...FOLDERS, roomFolders: [], roomsDir: '/made-up/dork/rooms' };
    const command: UiCommand = {
      action: 'browser_navigate',
      url: OWN_LINK,
      target: { roomId: 'room-launch' },
    };
    expect(await canvasPlacementRefusal(command, room, refusesAll)).toEqual({
      code: 'OWN_PAGE',
      command: {
        action: 'open_canvas',
        content: { type: 'browser', url: '/api/pages/pg_q3/view', title: 'k3y9.dork.page' },
        target: { roomId: 'room-launch' },
      },
    });
  });

  it('keeps the title the agent gave, one-on-one and in a room', async () => {
    ownsOnePage();
    const room = { ...FOLDERS, roomFolders: [], roomsDir: '/made-up/dork/rooms' };
    const command: UiCommand = {
      action: 'open_canvas',
      content: { type: 'browser', url: OWN_LINK, title: 'Launch slides' },
    };
    for (const folders of [FOLDERS, room]) {
      expect(await canvasPlacementRefusal(command, folders, refusesAll)).toMatchObject({
        command: { content: { title: 'Launch slides' } },
      });
    }
  });

  it('is still refused when it is someone else’s page', async () => {
    ownsOnePage();
    const command: UiCommand = { action: 'browser_navigate', url: 'https://example.com/' };
    expect(await canvasPlacementRefusal(command, FOLDERS, refusesAll)).toMatchObject({
      code: 'EMBED_REFUSED',
    });
  });

  it('is refused when no lookup is installed, or the lookup fails', async () => {
    const command: UiCommand = { action: 'browser_navigate', url: OWN_LINK };
    expect(await canvasPlacementRefusal(command, FOLDERS, refusesAll)).toMatchObject({
      code: 'EMBED_REFUSED',
    });
    setOwnPageResolver(async () => {
      throw new Error('DorkOS Publish did not answer');
    });
    expect(await canvasPlacementRefusal(command, FOLDERS, refusesAll)).toMatchObject({
      code: 'EMBED_REFUSED',
    });
  });

  it('is not looked up at all when the site allows framing', async () => {
    let asked = 0;
    setOwnPageResolver(async () => {
      asked += 1;
      return { pageId: 'pg_q3' };
    });
    const command: UiCommand = { action: 'browser_navigate', url: OWN_LINK };
    expect(await canvasPlacementRefusal(command, FOLDERS, allowsAll)).toBeNull();
    expect(asked).toBe(0);
  });
});

describe('the app address of an own page', () => {
  const content = { type: 'browser', url: '/api/pages/pg_q3/view' } as const;

  it('is not a file outside the folder', async () => {
    const command: UiCommand = { action: 'open_canvas', content };
    expect(await canvasPlacementRefusal(command, FOLDERS, refusesAll)).toBeNull();
    expect(canvasContentRefusal(content, FOLDERS.cwd)).toBeNull();
  });
});
