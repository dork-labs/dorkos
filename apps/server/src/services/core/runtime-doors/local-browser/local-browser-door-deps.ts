/**
 * What the Agent browser's human controls on the capability mount read (DOR-4978), and the answer
 * a door gives where the browser did not start on this computer.
 *
 * Boot hands every part in (`startup/steps/capabilities.ts`), so the doors import no browser,
 * profile store or audit trail themselves.
 *
 * @module services/core/runtime-doors/local-browser/local-browser-door-deps
 */
import type { LocalBrowserCapabilities } from '@dorkos/shared/local-browser';

import type { RecordAuditInput } from '../../../record/audit/audit-trail.js';
import type { LocalBrowserProfileStore } from '../../../session/local-browser/profile-store.js';
import type { LocalBrowserService } from '../../../session/local-browser/service.js';
import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import type { BrowserRefusalFacts } from './local-browser-refusals.js';

/** The browser service's human controls the doors call. */
type LocalBrowserControls = Pick<LocalBrowserService, 'handover' | 'personSession'>;

/** The named profiles, and what decides whether one may be shared with an agent. */
export interface LocalBrowserProfileDeps {
  /** The profile records. */
  profiles: LocalBrowserProfileStore;
  /** Share admission for the explicitly selected agent chat and its live turn. */
  mayShare?(agentId: string, sessionId?: string): Promise<boolean>;
  /** The registered agent with this id and its folder's real path, or undefined. */
  agent(agentId: string): { name: string; projectPath: string } | undefined;
}

/** What the doors read from the composition root. */
export interface LocalBrowserDoorDeps {
  /** The browser modes this computer has (`LocalBrowserService.capabilities`). */
  modes: () => LocalBrowserCapabilities;
  /** The named profiles and who may use them (`LocalBrowserProfileStore`). */
  profiles: Pick<LocalBrowserProfileStore, 'list' | 'get' | 'bind' | 'unbind'>;
  /** Which agents a profile may be shared with, and when. */
  sharing: Pick<LocalBrowserProfileDeps, 'mayShare' | 'agent'>;
  /** The browser's handoff and the person's page controls. */
  controls: LocalBrowserControls;
  /** Clearing a profile's sign-ins, or deleting it (`LocalBrowserService.profileRemoval`). */
  removal: {
    forget(profileId: string | null): Promise<void>;
    delete(profileId: string): Promise<void>;
  };
  /** The browser refusal an error is, or undefined for any other error. */
  refusalOf: (error: unknown) => BrowserRefusalFacts | undefined;
  /** The audit trail's writer, for the removals' Activity rows. */
  audit: (input: RecordAuditInput) => void;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The Agent browser's human controls, once the browser service and its profiles started. */
    localBrowserDoorDeps?: LocalBrowserDoorDeps;
  }
}

/** The browser service as boot hands it in. */
type BrowserService = Pick<
  LocalBrowserService,
  'capabilities' | 'handover' | 'personSession' | 'profileRemoval'
>;

/**
 * The doors' deps as the composition root spreads them in: none until the profiles started,
 * where the hand routes did not run either.
 *
 * @param browser - The browser service.
 * @param profiles - The profiles and their sharing rules, once the profile store started.
 * @param wiring - Boot's test for a browser refusal, and the audit trail's writer.
 */
export function localBrowserDoorDepsOf(
  browser: BrowserService,
  profiles: LocalBrowserProfileDeps | undefined,
  wiring: Pick<LocalBrowserDoorDeps, 'refusalOf' | 'audit'>
): Pick<CapabilityDeps, 'localBrowserDoorDeps'> {
  if (!profiles) return {};
  const store = profiles.profiles;
  return {
    localBrowserDoorDeps: {
      modes: () => browser.capabilities(),
      profiles: store,
      sharing: profiles,
      controls: browser,
      removal: {
        forget: (profileId) => browser.profileRemoval.forget(profileId),
        delete: (profileId) => browser.profileRemoval.delete(profileId, store),
      },
      ...wiring,
    },
  };
}

/** What a door answers where the browser did not start, as the mount does for a domain that did not. */
const NOT_HERE = "This isn't available on this computer.";

/** The 404 a door answers where the browser did not start (no hand route was mounted there). */
export const OFF_404 = {
  code: 'unknown_capability',
  detail: NOT_HERE,
} as const;

/** The 404 every door documents: no browser on this computer. */
export const OFF = {
  description: '`unknown_capability`: the Agent browser did not start on this computer',
  says: { LOCAL_BROWSER_OFF: OFF_404 },
} as const;

/**
 * The doors' deps, or the refusal a door answers without them.
 *
 * @param deps - The capability deps.
 */
export function doorDeps(deps: CapabilityDeps): LocalBrowserDoorDeps {
  if (!deps.localBrowserDoorDeps)
    throw new CapabilityToolError({ code: 'LOCAL_BROWSER_OFF', error: NOT_HERE });
  return deps.localBrowserDoorDeps;
}

/** Where every door sits: the owner, at this computer. */
export const AREA_NOTE =
  'the owner’s own browser controls; agents use the browser through its own tools';
