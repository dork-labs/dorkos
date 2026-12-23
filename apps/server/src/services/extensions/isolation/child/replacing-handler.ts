/**
 * The child half of a `reverse` ctx member that holds one handler, where a
 * second call replaces the first, as in-process: `inbox.onAction` and
 * `connections.onEvent`. The host's real ctx replaces it there, and the old
 * one is forgotten here.
 *
 * Bundled into the child with `proxy-ctx.ts`: no server-only imports.
 *
 * @module services/extensions/isolation/child/replacing-handler
 */

/** A reverse handler as the proxy holds it. */
interface ExposedHandler {
  resolve(method: string, signal: AbortSignal): ((...args: unknown[]) => unknown) | undefined;
}

/** Exposes a function under a fresh id; the returned function carries that id. */
type Expose = (path: string, exposed: ExposedHandler) => () => void;

/**
 * The proxy's binder for one replacing reverse member.
 *
 * @param path - The member's dotted path, e.g. `connections.onEvent`.
 * @param method - The method name the host calls it by in `rcall`.
 * @param expose - The proxy's `expose`.
 * @param exposes - The proxy's table of exposed handlers, to forget the replaced one.
 */
export function replacingHandler(
  path: string,
  method: string,
  expose: Expose,
  exposes: { delete(id: number): boolean }
): () => (handler: unknown) => () => void {
  let currentId: number | null = null;
  return () => (handler: unknown) => {
    if (typeof handler !== 'function') throw new TypeError(`${path} needs a handler function.`);
    if (currentId !== null) exposes.delete(currentId);
    const unregister = expose(path, {
      resolve: (called) =>
        called === method ? (handler as (...args: unknown[]) => unknown) : undefined,
    });
    currentId = (unregister as { exposeId?: number }).exposeId ?? null;
    return unregister;
  };
}
