/**
 * `GET /api/page-views/:token/*`: the files of a fresh copy of one of the
 * owner's own published pages, for the canvas's frame (project canvas-html).
 *
 * The token comes from `page.view_token` (`POST /api/pages/{pageId}/view-token`,
 * the install's owner only). It is in the path, not a cookie, because the frame
 * is an opaque origin and carries no credential, so this path is exempt from
 * the session gate the way `/api/workbench/serve/*` is (`gated-paths.ts`). Only
 * the files in the kept copy's own list are served; this route never reads the
 * disk.
 *
 * The headers are the workbench serve route's: a response sandbox without
 * `allow-same-origin`, so the page can never call `/api/*` as the owner; framed
 * only by the app's own origins; never sniffed; never sending its address on.
 *
 * @module routes/page-owner-view
 */
import { Hono, type Context } from 'hono';
import { problem } from '@dorkos/http-kit';

import type { ApiEnv } from '../http/api-chain.js';
import { resolveAuthTrustedOrigins } from '../lib/trusted-origins.js';
import { isPersonalComputer } from '../services/core/server-role/role-checks.js';
import { cachedCopyFile, pageViewTokenSigner } from '../services/publishing/index.js';

const router = new Hono<ApiEnv>();

/** Serve one file of the token's copy; the root is its `index.html`. */
function handleView(c: Context<ApiEnv>) {
  // A hub mints no view token, nor does an agent computer, so none is good here.
  if (!isPersonalComputer())
    return problem(c, 'not_found', { detail: 'This computer shows no page views.' });
  const policy = `sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'self' ${resolveAuthTrustedOrigins().join(' ')}`;
  c.header('Content-Security-Policy', policy);
  c.header('X-Content-Type-Options', 'nosniff');
  // The token is in the path: never send it on in a Referer.
  c.header('Referrer-Policy', 'no-referrer');
  const verified = pageViewTokenSigner.verify(c.req.param('token') ?? '');
  if (!verified.ok) {
    return verified.error === 'expired'
      ? problem(c, 'unauthenticated', { detail: 'This view expired. Open the page again.' })
      : problem(c, 'forbidden', { detail: 'This view link isn’t valid. Open the page again.' });
  }
  const { pageId, digest } = verified.payload;
  const file = cachedCopyFile(pageId, digest, c.req.param('splat') || 'index.html');
  if (file === 'copy_gone') {
    return problem(c, 'not_found', { detail: 'This copy is gone. Open the page again.' });
  }
  if (file === 'no_file')
    return problem(c, 'not_found', { detail: 'That file isn’t in the page.' });
  c.header('Content-Type', file.contentType);
  c.header('Content-Length', String(file.bytes.byteLength));
  c.header('Content-Disposition', 'inline');
  c.header('Cache-Control', 'private, max-age=0, must-revalidate');
  if (c.req.method === 'HEAD') return c.body(null);
  return c.body(new Uint8Array(file.bytes));
}

router.get('/:token', handleView);
router.get('/:token/:splat{.+}', handleView);

export default router;
