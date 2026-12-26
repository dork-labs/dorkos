/**
 * What the page capabilities read and write (spec `publish-and-share` §8),
 * handed in at boot (`startup/steps/capability-wiring/publishing-deps.ts`), so
 * a test hands in a fake copy maker, an in-memory key and the contract's own
 * test service.
 *
 * @module services/publishing/publishing-deps
 */
import type { RecordAuditInput } from '../record/audit/audit-trail.js';
import type { CapabilityDeps } from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import type { CloudPublishKeySource } from './cloud-publish-key.js';
import type { PublishCopyLimits, PublishCopyPort } from './copy-port.js';
import type { DocRenderThread } from './doc-render-thread.js';
import type { PageRecordStore } from './page-records.js';
import type { PublishingKeyStore } from './publishing-key.js';

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present when boot wired publishing; gates the `page` and `publishing` domains. */
    publishingDeps?: PublishingDeps;
  }
}

/** The page capabilities' deps. */
export interface PublishingDeps {
  /** The copy maker, across the one port. */
  readonly copy: PublishCopyPort;
  /** The app's half of each page: its source and who saved each version. */
  readonly records: PageRecordStore;
  /** The account's key, kept as a credential. */
  readonly keys: PublishingKeyStore;
  /**
   * DorkOS Publish's origin (`DORKOS_PUBLISH_URL`), or `undefined` when none is
   * set. When set, it wins over the origin a Cloud key came with.
   */
  readonly serviceUrl: () => string | undefined;
  /** Asks DorkOS Cloud for a key when this install is linked; absent otherwise. */
  readonly cloudKey?: CloudPublishKeySource;
  /** The copy maker's own limits, from `publishing.limits`. */
  readonly copyLimits: () => PublishCopyLimits;
  /** Where a doc is rendered, off the server's thread and against the clock. */
  readonly docThread: DocRenderThread;
  /** An agent's folder, by its id; `undefined` for no such agent. */
  readonly agentFolderOf: (agentId: string) => string | undefined;
  /** An agent's id, by its folder; `undefined` for none registered there. */
  readonly agentIdOf: (agentFolder: string) => string | undefined;
  /** An agent's name, by its id; `undefined` for no such agent. */
  readonly agentNameOf: (agentId: string) => string | undefined;
  /**
   * The id of the channel a chat's page counts for: the one it is a seat of, or the one behind
   * the chats that started it; `undefined` for none, a direct message included. `savedAt` (ISO
   * 8601) is for a version saved earlier: a seat the chat held then counts, though it has moved.
   */
  readonly pageRoomIdOf: (chatId: string, savedAt?: string) => string | undefined;
  /** A channel by its id, with the name a person calls it now; `undefined` for none. */
  readonly channelNamed: (roomId: string) => { roomId: string; name: string } | undefined;
  /** Whether the calling turn has read words from outside the team. */
  readonly turnReadOutsideWords: (context: CapabilityHandlerContext) => boolean;
  /** Record an action the calling turn's mark refused (spec `fewer-asks` §5.3). */
  readonly recordMarkRefused: (context: CapabilityHandlerContext, action: string) => void;
  /** Mark the calling turn as one that read outside words. */
  readonly markOutside: (context: CapabilityHandlerContext) => void;
  /** Record one audit row as the caller (`runAsAgent` for an agent's turn). */
  readonly audit: (context: CapabilityHandlerContext, input: RecordAuditInput) => void;
  /**
   * Whether sharing a page is on: the Published pages setting
   * (`publishedPages.enabled`, on by default). Absent is off, so no share call
   * reaches DorkOS Publish, nor asks Cloud for a new key, while it is off.
   */
  readonly sharingOn?: () => boolean;
  /** The fetch the contract client calls with; the global one by default. */
  readonly fetch?: typeof fetch;
  /** The clock, for the app's records. */
  readonly now?: () => Date;
}

/**
 * The deps, or a wiring bug caught at boot by `assertDeps`.
 *
 * @param deps - The registry's dependency bag.
 */
export function publishingDepsOf(deps: CapabilityDeps): PublishingDeps {
  if (!deps.publishingDeps) throw new Error('Page capability invoked without its deps.');
  return deps.publishingDeps;
}
