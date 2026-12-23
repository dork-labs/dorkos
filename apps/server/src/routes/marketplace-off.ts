/**
 * What `/api/marketplace` answers while the marketplace is not running on this
 * computer (DOR-4777).
 *
 * The install flows need the extension manager and Relay's adapter manager, so
 * without either `startup/marketplace.ts` builds nothing and the real group is
 * never mounted. Left at that, a call got the API's bare 404, which the CLI
 * reads as a DorkOS older than itself (the capability mount's reads say the
 * same, `unknown_capability`). This stand-in is
 * mounted then, and only then (`http/hono-api.ts`): it answers every path and
 * method with a 503 problem document: one of {@link MARKETPLACE_OFF_CODES} and
 * one sentence saying why. It only refuses; it reads and writes nothing.
 *
 * @module routes/marketplace-off
 */
import type { Hono, MiddlewareHandler } from 'hono';
import { problem, problemBody } from '@dorkos/http-kit';
import { MARKETPLACE_OFF_CODES } from '@dorkos/shared/constants';
import type { ApiEnv } from '../http/api-chain.js';
import type { CapabilityDoorPorts } from './capability-dispatch.js';

/** Why the marketplace is off, as every `/api/marketplace` call answers it. */
export interface MarketplaceOff {
  /** One of {@link MARKETPLACE_OFF_CODES}. */
  code: (typeof MARKETPLACE_OFF_CODES)[keyof typeof MARKETPLACE_OFF_CODES];
  /** The one sentence a person reads, in the CLI and in the boot log. */
  message: string;
}

/**
 * Why the marketplace did not start, for a personal computer (a hub or agent
 * computer never serves it, and says so on its own).
 *
 * `DORKOS_RELAY_ENABLED` locks the Settings switch while it is set, so when it
 * is what turned Relay off the sentence names it instead of the switch. Replay
 * isolation (a dev-only mode) also keeps Relay off with no variable set; that
 * case reads as the switch, which is close enough there.
 *
 * @param relayEnabled - Whether Relay was set to start at boot.
 * @param relayOverride - `DORKOS_RELAY_ENABLED` as parsed, `undefined` when unset.
 * @returns The code and sentence.
 */
export function marketplaceOffReason(
  relayEnabled: boolean,
  relayOverride: boolean | undefined
): MarketplaceOff {
  if (relayEnabled) {
    return {
      code: MARKETPLACE_OFF_CODES.NOT_STARTED,
      message:
        "The marketplace didn't start because extensions or agent messaging (Relay) " +
        'failed to start: the reason is in the DorkOS log.',
    };
  }
  return {
    code: MARKETPLACE_OFF_CODES.NEEDS_RELAY,
    message:
      relayOverride === false
        ? 'The marketplace needs agent messaging (Relay), which DORKOS_RELAY_ENABLED=false ' +
          'turns off: set it to true, then restart DorkOS.'
        : 'The marketplace needs agent messaging (Relay), which is off: turn it on in ' +
          'Settings › Advanced › Tools, then restart DorkOS.',
  };
}

/**
 * Mount the stand-in on `app`: every request to `/api/marketplace` or below it
 * answers a 503 problem with the reason's code, and its sentence as the detail.
 *
 * It is middleware, mounted ahead of the capability mount (`http/hono-api.ts`),
 * because that mount serves the marketplace's reads whether or not the
 * marketplace started; a hand group after it would answer only the rest.
 * Middleware ahead of the mount is not a claim on its paths
 * (`assertNoCapabilityRouteCollisions`).
 *
 * @param app - The API app, before the capability mount.
 * @param off - The reason from {@link marketplaceOffReason}.
 */
export function mountMarketplaceOff(app: Hono<ApiEnv>, off: MarketplaceOff): void {
  const refuse: MiddlewareHandler<ApiEnv> = async (c) =>
    problem(c, off.code, { detail: off.message });
  app.use('/api/marketplace', refuse);
  app.use('/api/marketplace/*', refuse);
}

/**
 * Mount the same answer for a marketplace that started but whose extension
 * system's first scan then failed (it runs behind the open port): from that
 * moment every `/api/marketplace` call answers as {@link mountMarketplaceOff}
 * does, as when a failed start left nothing to build the marketplace on.
 * Until then each call goes on to the real group.
 *
 * @param app - The API app, before the capability mount.
 * @param offNow - The reason, read per request, or `undefined` while it is on.
 */
export function mountMarketplaceOffWhen(
  app: Hono<ApiEnv>,
  offNow: () => MarketplaceOff | undefined
): void {
  const refuseWhenOff: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const off = offNow();
    if (!off) return next();
    return problem(c, off.code, { detail: off.message });
  };
  app.use('/api/marketplace', refuseWhenOff);
  app.use('/api/marketplace/*', refuseWhenOff);
}

/** What the marketplace precheck reads: the API's marketplace facts, on every request. */
export interface MarketplaceMountFact {
  /** Present only when the marketplace started. */
  readonly marketplace?: unknown;
  /** Why it did not start, when it did not (ignored while {@link marketplace} is set). */
  readonly marketplaceOff?: MarketplaceOff;
  /** Why a started marketplace is off now, or `undefined` while it is on. */
  readonly marketplaceOffNow?: () => MarketplaceOff | undefined;
}

/**
 * The doors' ports with the `marketplace` precheck added (`http.precheck:
 * 'marketplace'`, DOR-4978): a marketplace capability the mount serves answers
 * exactly what {@link mountMarketplaceOff} and {@link mountMarketplaceOffWhen}
 * answer, on its REST path and on `/invoke`, before any bar and before its
 * input is read. Read from the same facts `http/hono-api.ts` mounts those on.
 *
 * @param ports - The ports boot handed over, if any.
 * @param fact - The app's route deps, read on every request.
 * @returns The ports the mount and `/invoke` run.
 */
export function withMarketplacePrecheck(
  ports: CapabilityDoorPorts | undefined,
  fact: MarketplaceMountFact
): CapabilityDoorPorts {
  const offNow = (): MarketplaceOff | undefined =>
    fact.marketplace ? fact.marketplaceOffNow?.() : fact.marketplaceOff;
  return {
    ...ports,
    prechecks: {
      ...ports?.prechecks,
      marketplace: () => {
        const off = offNow();
        return off ? problemBody(off.code, { detail: off.message }) : undefined;
      },
    },
  };
}
