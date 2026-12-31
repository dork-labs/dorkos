/**
 * The fixed id a banner is posted under. It holds everything the app needs to
 * pick the banner up again later: which of the three pipelines it came from,
 * that pipeline's own key for it, and the route a click opens.
 *
 * The route is in the id, not only in the group, because the id is all macOS
 * gives back when a click on an old banner is what starts the app.
 *
 * @module main/notifications/banner-id
 */

const BANNER_FAMILIES = ['ask', 'standing', 'note'] as const;

/**
 * Which pipeline a banner came from: a live Ask, a standing condition, or an
 * Activity notification.
 */
type BannerFamily = (typeof BANNER_FAMILIES)[number];

/** What a banner's id says. */
interface BannerRef {
  family: BannerFamily;
  /** The interaction id, subject key or notification id. */
  key: string;
  /** The client route a click opens. */
  route: string;
}

/**
 * Build the id a banner is posted under.
 *
 * @param family - The pipeline it came from.
 * @param key - The interaction id, subject key or notification id.
 * @param route - The client route a click opens.
 */
export function bannerId(family: BannerFamily, key: string, route: string): string {
  return `${family}:${encodeURIComponent(key)}:${route}`;
}

/**
 * Read a banner's id back, or `null` for one that is not in this form, such as
 * a random id.
 *
 * @param id - The id macOS holds.
 */
export function parseBannerId(id: string): BannerRef | null {
  const [, name, key, route] = /^([a-z]+):([^:]+):(\/(?![/\\]).*)$/s.exec(id) ?? [];
  const family = BANNER_FAMILIES.find((known) => known === name);
  if (!family || !key || !route) return null;
  try {
    return { family, key: decodeURIComponent(key), route };
  } catch {
    return null;
  }
}

/**
 * The route to open when a click on a banner is what started the app, or
 * `null` for any other launch. A button on the banner opens it too: the request
 * is answered in the app, never from a launch.
 *
 * @param launchInfo - What Electron's `ready` event carries on macOS.
 */
export function launchRoute(launchInfo: unknown): string | null {
  const id = (launchInfo as { identifier?: unknown } | null | undefined)?.identifier;
  return typeof id === 'string' ? (parseBannerId(id)?.route ?? null) : null;
}
