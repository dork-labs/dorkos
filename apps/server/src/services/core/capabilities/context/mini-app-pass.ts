/**
 * The registry's half of the `mini-app` bar (`http.callerBar: 'mini-app'`, DOR-4978): proof the
 * mount ran the door's check (`routes/mini-app-bar.ts`) on the real request, for the mini app the
 * path names.
 *
 * Its own class in its own slot, never a person bar's pass: an agent passes the `own-write` door,
 * so the pass says nothing about a person. It names its door, so one door's pass never opens
 * another, and its mini app, so it opens a call for that mini app only. A call that carries none
 * (in-process, the CLI's own registry, the request tool) is refused before its input is read.
 *
 * @module services/core/capabilities/context/mini-app-pass
 */
import type { HttpSurface, MiniAppDoor } from '@dorkos/shared/capabilities';
import type { AuthorRecord } from '../../../rooms/author-registry.js';
import type { RoomViewer } from '../../member-checks/member-gate.js';
import { CapabilityToolError } from '../mcp-envelope.js';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /** Proof the `mini-app` bar passed for this request, minted only by {@link miniAppPassed}. */
    miniAppPass?: MiniAppPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: who the bar found calling, at a door that works it
     * out (`MINI_APP_CALLER_DOORS`). Read off a genuine pass only.
     */
    readonly miniApp?: MiniAppCaller;
  }
}

/** Who is calling through a mini app, as its door worked it out on the real request. */
export interface MiniAppCaller {
  /** The mini app's name, from its manifest. */
  readonly appName: string;
  /** The window the call came from (`X-Client-Id`), or empty. */
  readonly clientId: string;
  /** The person, as a room author. Absent at a door that needs none. */
  readonly author?: AuthorRecord;
  /** The person's room viewer, made when asked. Absent at a door that needs none. */
  readonly viewer?: () => RoomViewer;
  /** Whether a turn this call starts is held to the runtime's default. */
  readonly turnHeld?: boolean;
}

/** Proof the `mini-app` bar passed. Only this module constructs one. */
class MiniAppPassMarker {
  constructor(
    /** The door whose check ran. */
    readonly door: MiniAppDoor,
    /** The mini app the check ran for. */
    readonly appId: string,
    /** Who the check found calling, at a door that works it out. */
    readonly caller: MiniAppCaller | undefined
  ) {
    if (caller) Object.freeze(caller);
    Object.freeze(this);
  }
}

/** An opaque proof the `mini-app` bar passed. Never a person proof. */
export type MiniAppPass = MiniAppPassMarker;

/**
 * Mint the proof, after the door's check passed on the real request. Only the HTTP mount calls this.
 *
 * @param door - The door whose check ran.
 * @param appId - The mini app it ran for.
 * @param caller - Who it found calling, at a door that works it out.
 */
export function miniAppPassed(
  door: MiniAppDoor,
  appId: string,
  caller?: MiniAppCaller
): MiniAppPass {
  return new MiniAppPassMarker(door, appId, caller);
}

/**
 * Refuse a call that carries no genuine proof for its own door and mini app.
 *
 * @param http - The capability's HTTP surface, declaring the bar.
 * @param supplied - What the door handed `registry.invoke`.
 * @param input - The call's raw input; its `id` is the mini app it acts on.
 * @returns Who the door found calling, for the handler.
 * @throws CapabilityToolError `NOT_ON_THIS_SURFACE` for a call the mount's bar did not pass.
 */
export function assertMiniAppPassed(
  http: Pick<HttpSurface, 'miniAppDoor'>,
  supplied: { readonly miniAppPass?: unknown },
  input: unknown
): { readonly miniApp?: MiniAppCaller } {
  const pass = supplied.miniAppPass;
  const id = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : null;
  if (pass instanceof MiniAppPassMarker && pass.door === http.miniAppDoor && pass.appId === id) {
    return pass.caller ? { miniApp: pass.caller } : {};
  }
  throw new CapabilityToolError({
    code: 'NOT_ON_THIS_SURFACE',
    error: 'Only a request to this mini app’s own address can do this.',
  });
}
