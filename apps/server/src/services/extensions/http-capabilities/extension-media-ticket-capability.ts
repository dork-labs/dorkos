/**
 * `extensions.create_media_ticket`: a short-lived link a mini app's frame plays a video from, as
 * the capability mount serves it on `POST /api/extensions/{id}/media-tickets` (DOR-4978, once a
 * hand route).
 *
 * Asked by the person's own window for its mini app's `api.mediaUrl(path)`: the `mini-app` bar's
 * `window` door (`routes/mini-app-bar.ts`), so never an agent, a key or a page elsewhere, and
 * never for another mini app's videos. Only its own path answers. Playing one is the ticket's own
 * route (`routes/extension-media.ts`).
 *
 * @module services/extensions/http-capabilities/extension-media-ticket-capability
 */
import { z } from 'zod';

import { defineCapability, ownRefusals } from '../../core/capabilities/capability-definition.js';
import { MEDIA_URL_PREFIX, mintMediaTicket, normalizeMediaPath } from '../http/media-tickets.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import { readyExtensionPersonDeps } from './extension-person-capabilities.js';

/** The longest path a ticket takes. */
const PATH_MAX_CHARS = 4000;

const refusals = ownRefusals({
  MEDIA_APP_NOT_RUNNING: {
    status: 404,
    code: 'not_found',
    detail: 'That app is not running, or cannot stream video.',
    when: 'the mini app is not running, or cannot stream video',
  },
  MEDIA_BAD_PATH: {
    status: 400,
    code: 'invalid_request',
    detail: 'Use a path inside this app.',
    when: 'the path is not one inside the mini app',
  },
});

/** `extensions.create_media_ticket`: a link that plays one video of one running mini app. */
export const createMediaTicketCapability = defineCapability({
  id: 'extensions.create_media_ticket',
  title: 'Get a link that plays a mini app’s video',
  description:
    'What `api.mediaUrl()` calls: a link its frame’s player loads, for one path below the mini ' +
    'app’s own routes. It lasts 10 minutes after its last use, 2 hours at most, and ends when the ' +
    'mini app stops, reloads or updates. Only the person’s own DorkOS window may ask.',
  tier: 'act',
  area: null,
  areaNote: 'a player link for one mini app’s own window, which no agent may ask for',
  network: 'handler-rules',
  input: z.object({
    id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.'),
    // Checked by the handler, once the mini app is known to run.
    path: z
      .unknown()
      .describe('The path below the mini app, like `/videos/intro.mp4`.')
      .openapi({ type: 'string', maxLength: PATH_MAX_CHARS }),
  }),
  output: z.object({ url: z.string().describe('The link, on this server.') }),
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/media-tickets',
      success: 201,
      callerBar: 'mini-app',
      miniAppDoor: 'window',
      noStore: true,
      inputRefusal: {
        detail: 'Use a path inside this app.',
        fields: { id: 'Use a valid extension ID.' },
      },
    },
  },
  invoke: async (deps, { id, path }) => {
    const { manager } = await readyExtensionPersonDeps(deps);
    const manifest = manager.get(id)?.manifest;
    const running = manager.getMediaFetch(id);
    if (!manifest || manifest.clientApiVersion !== 2 || !manifest.capabilities?.http || !running) {
      throw refusals.refuse('MEDIA_APP_NOT_RUNNING');
    }
    const subPath = typeof path === 'string' ? normalizeMediaPath(path) : null;
    if (subPath === null) throw refusals.refuse('MEDIA_BAD_PATH');
    return { url: `${MEDIA_URL_PREFIX}${mintMediaTicket(id, subPath, running)}` };
  },
});
