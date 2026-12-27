/**
 * The registry's half of the `place` bar (`http.callerBar: 'place'`, DOR-4978): proof the mount ran
 * the bar (`lib/http/place-bar.ts`) on the real request and the caller is at this computer.
 *
 * Its own class in its own slot, never a person bar's pass: it says where the caller is and nothing
 * about who, so it opens no other bar, no other bar's pass opens it, and the handler is handed
 * nothing. A call that carries none (in-process, the CLI's own registry, the request tool) is
 * refused before its input is read.
 *
 * @module services/core/capabilities/context/place-pass
 */
import { CapabilityToolError } from '../mcp-envelope.js';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /** Proof the `place` bar passed for this request, minted only by {@link placePassed}. */
    placePass?: PlacePass;
  }
}

/** Proof the `place` bar passed. Only this module constructs one. */
class PlacePassMarker {
  /** Where the caller is: the one thing the bar asked. */
  readonly at = 'this-computer';
  constructor() {
    Object.freeze(this);
  }
}

/** An opaque proof the `place` bar passed. Never a person proof. */
export type PlacePass = PlacePassMarker;

/** Mint the proof, after the `place` bar passed on the real request. Only the HTTP mount calls this. */
export function placePassed(): PlacePass {
  return new PlacePassMarker();
}

/**
 * Refuse a call that carries no genuine proof, for a capability behind the `place` bar.
 *
 * @param supplied - What the door handed `registry.invoke`.
 * @throws CapabilityToolError `NOT_ON_THIS_SURFACE` for a call the mount's bar did not pass.
 */
export function assertAtPlace(supplied: { readonly placePass?: unknown }): void {
  if (supplied.placePass instanceof PlacePassMarker) return;
  throw new CapabilityToolError({
    code: 'NOT_ON_THIS_SURFACE',
    error: 'Only a request to DorkOS on this computer can do this.',
  });
}
