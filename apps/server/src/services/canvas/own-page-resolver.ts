/**
 * Whether a web address a canvas was asked to open is one of this install's
 * own published pages (project canvas-html). Such a page refuses to be framed,
 * so the canvas shows the owner a fresh local copy instead, by the page's
 * stable address (`ownPageViewUrl`), rather than refusing it.
 *
 * The canvas does not know about publishing: the server's startup hands it the
 * lookup (`startup/steps/capability-wiring/publishing-deps.ts`). Until then, and
 * in a test that hands none, no address is anyone's own page.
 *
 * @module services/canvas/own-page-resolver
 */

/**
 * One of this install's own pages. Only its id: the page's title is private to
 * its owner, so it never reaches a canvas document.
 */
export interface ResolvedOwnPage {
  /** The page's id on DorkOS Publish. */
  readonly pageId: string;
}

/** Finds this install's own page whose link has an address's origin, or `null`. */
export type OwnPageResolver = (url: string) => Promise<ResolvedOwnPage | null>;

let resolver: OwnPageResolver | undefined;

/**
 * Install the lookup, or clear it.
 *
 * @param next - The lookup; `undefined` clears it.
 */
export function setOwnPageResolver(next: OwnPageResolver | undefined): void {
  resolver = next;
}

/**
 * The install's own page at an address, or `null` when it is none of them or
 * no lookup is installed. A lookup that throws is `null` too.
 *
 * @param url - The address a canvas was asked to open.
 */
export async function ownPageAt(url: string): Promise<ResolvedOwnPage | null> {
  if (!resolver) return null;
  return resolver(url).catch(() => null);
}
