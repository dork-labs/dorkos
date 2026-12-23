/**
 * What a kit handler answers with besides plain data: a refusal
 * ({@link KitToolError}) and a picture ({@link KitImageResult}). The in-process
 * runner turns each into the plain outcome the home reads, and the home's
 * adapter turns that back into the capability's own `CapabilityToolError` or
 * `CapabilityImageResult`, so every MCP door answers as before.
 *
 * The kit has its own two classes rather than the capability port's because a
 * port imports no domain, so the capability port cannot import these and the
 * kit cannot import the port's (spec `computer-side-starts-alone` §5.9, an open
 * question for the architect). Each is a class, so `instanceof` cannot be
 * produced by a wire payload.
 *
 * @module services/core/capability-kit/kit-results
 */

/** A kit handler's refusal: the plain `{ code?, error, ... }` payload the agent reads. */
export class KitToolError extends Error {
  /**
   * Wrap the payload a kit handler refuses with.
   *
   * @param payload - The plain error payload, usually `{ code, error }`.
   */
  constructor(public readonly payload: unknown) {
    super('Kit tool returned an error result.');
    this.name = 'KitToolError';
  }
}

/** A kit handler's result that carries one picture beside its JSON. */
export class KitImageResult {
  /**
   * Pair one picture with the JSON that describes it.
   *
   * @param image - The picture: base64 bytes and the media type they are.
   * @param payload - The JSON that goes beside it.
   */
  constructor(
    readonly image: { readonly data: string; readonly mimeType: string },
    readonly payload: unknown
  ) {}
}
