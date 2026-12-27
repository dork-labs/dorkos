/**
 * Who a call is to a canvas document's channel, for a capability that declares
 * `http.documentActor`: the actor the hand document routes made from the request.
 *
 * - **Made by the server.** Only the HTTP dispatcher mints it, from the document channel's own
 *   `actor(request, access)`, handed in at boot (`CapabilityDoorPorts.documentActor`). The access
 *   is the declared one, never the input's.
 * - **Its own path only.** A document grant stays tied to the request that carried it, so
 *   `/invoke`, MCP and an in-process call are refused before the input is read
 *   ({@link assertDocumentActor}).
 * - **Asked in the handler's turn.** Making the actor may refuse. That happens when the handler
 *   asks, after the checks its hand route ran first, and throws the channel's own refusal.
 *
 * A look-alike built by hand or read off an input is dropped: the registry opens only a pass
 * this module minted.
 *
 * @module services/core/capabilities/context/document-actor
 */
import type { DocChannelActor } from '../../../canvas/doc-channel/authorization.js';
import type { CapabilityDefinition } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /** The call's document actor, minted only by {@link mintDocumentActorPass}. */
    documentActorPass?: DocumentActorPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: who the caller is to the document channel, made
     * when first asked, or a throw of the channel's own refusal. Present on every call of a
     * capability that declares `http.documentActor`, and on no other.
     */
    readonly documentActor?: () => DocChannelActor;
  }
}

/** A minted document actor: only this module constructs one. */
class DocumentActorPassMarker {
  /** Make the actor the first time it is asked for. */
  readonly read: () => DocChannelActor;

  constructor(make: () => DocChannelActor) {
    let made: DocChannelActor | undefined;
    this.read = () => (made ??= make());
    Object.freeze(this);
  }
}

/** An opaque, frozen document actor pass, minted by {@link mintDocumentActorPass}. */
export type DocumentActorPass = DocumentActorPassMarker;

/**
 * Mint the pass for one call. Nothing is worked out until a handler reads it.
 *
 * @param make - Makes the actor from the real request.
 */
export function mintDocumentActorPass(make: () => DocChannelActor): DocumentActorPass {
  return new DocumentActorPassMarker(make);
}

/**
 * Refuse a call that carries no genuine pass, for a capability that declares `http.documentActor`.
 *
 * @param capability - The capability being invoked.
 * @param supplied - What the door handed `registry.invoke`.
 * @throws CapabilityToolError `NOT_ON_THIS_SURFACE` from every door but its own path.
 */
export function assertDocumentActor(
  capability: Pick<CapabilityDefinition, 'surfaces'>,
  supplied: { readonly documentActorPass?: unknown }
): void {
  if (capability.surfaces.http?.documentActor === undefined) return;
  if (supplied.documentActorPass instanceof DocumentActorPassMarker) return;
  throw new CapabilityToolError({
    code: 'NOT_ON_THIS_SURFACE',
    error: 'Only the document’s own path can do this.',
  });
}

/**
 * The document actor's half of the handler context: the reader inside a genuine pass, and nothing
 * for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function documentActorContext(supplied: { readonly documentActorPass?: unknown }): {
  readonly documentActor?: () => DocChannelActor;
} {
  const pass = supplied.documentActorPass;
  return pass instanceof DocumentActorPassMarker ? { documentActor: pass.read } : {};
}
