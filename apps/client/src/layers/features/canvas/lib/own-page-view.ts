/**
 * Turn one of this install's own published pages into a frame (spec: the owner
 * sees their own private page inside DorkOS).
 *
 * The canvas document holds only the stable `/api/pages/<id>/view` address. To
 * show it, the viewer asks the server for a short-lived copy
 * (`Transport.createPageView`); only the install's owner gets one, so every
 * other room member sees a "private" state and never the page.
 *
 * @module features/canvas/lib/own-page-view
 */
import type { Transport } from '@dorkos/shared/transport';
import { responseErrorDetails } from '@/layers/shared/lib';

/** What the server answered for a page view. */
export type OwnPageView =
  | { state: 'ok'; url: string; matchesPublished: boolean }
  | { state: 'private' }
  | { state: 'gone' }
  | { state: 'unreachable' };

/** The path every copy is served under: nothing else is ever framed. */
const PAGE_VIEW_PATH = '/api/page-views/';

/** Whether an address is on the copy route, by its path. */
function onCopyRoute(url: string): boolean {
  try {
    return new URL(url, globalThis.location?.href).pathname.startsWith(PAGE_VIEW_PATH);
  } catch {
    return false;
  }
}

/**
 * Ask for a short-lived copy of one of this install's own pages.
 *
 * @param transport - The app's transport.
 * @param pageId - The page's id.
 */
export async function requestOwnPageView(
  transport: Pick<Transport, 'createPageView'>,
  pageId: string
): Promise<OwnPageView> {
  let answer: Awaited<ReturnType<Transport['createPageView']>>;
  try {
    answer = await transport.createPageView(pageId);
  } catch (error) {
    const status = responseErrorDetails(error)?.status;
    if (status === 401 || status === 403) return { state: 'private' };
    if (status === 404) return { state: 'gone' };
    return { state: 'unreachable' };
  }
  // Only an address on this app's own copy route is framed, whatever the answer says.
  if (typeof answer.url !== 'string' || !onCopyRoute(answer.url)) return { state: 'unreachable' };
  return { state: 'ok', url: answer.url, matchesPublished: answer.matchesPublished !== false };
}
