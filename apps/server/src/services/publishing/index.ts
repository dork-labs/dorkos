/**
 * Published pages, the app's half (spec `publish-and-share` §4.1, §8, step
 * PS5): the `page.*` capabilities, the DorkOS Publish key setting, and the
 * contract client they share. Space side: the copy itself is made on the
 * computer side, through the one port (`copy-port.ts`), which boot wires.
 *
 * @module services/publishing
 */
import type { CapabilityDomain } from '../core/capabilities/capability-definition.js';
import {
  pageGetCapability,
  pageListCapability,
  pageOpensCapability,
  pagePreviewCapability,
} from './page-read-capabilities.js';
import {
  pagePublishCapability,
  pageTakeDownCapability,
  pageUpdateCapability,
} from './page-write-capabilities.js';
import {
  pageListAddCapability,
  pageNewPasswordCapability,
  pageShareLinkCapability,
  pageSharePasswordCapability,
  pageUnshareCapability,
} from './page-share-capabilities.js';
import {
  publishingClearKeyCapability,
  publishingKeyStatusCapability,
  publishingSetKeyCapability,
} from './publishing-key-capabilities.js';
import { withPageCallerCheck } from './page-caller-check.js';
import { publishingDepsOf } from './publishing-deps.js';
import { pageViewTokenCapability } from './page-view-token-capability.js';

export { createPageRecordStore } from './page-records.js';
export { createPublishingKeyStore } from './publishing-key.js';
export { cachedCopyFile, findOwnPageByOrigin, pageViewTokenSigner } from './page-owner-view.js';

/** The page capabilities (§8.1), each behind the one caller check (`page-caller-check.ts`). */
export const pageDomain: CapabilityDomain = {
  name: 'page',
  assertDeps: publishingDepsOf,
  capabilities: [
    pagePreviewCapability,
    pagePublishCapability,
    pageUpdateCapability,
    pageListCapability,
    pageGetCapability,
    pageOpensCapability,
    pageTakeDownCapability,
    pageSharePasswordCapability,
    pageShareLinkCapability,
    pageNewPasswordCapability,
    pageListAddCapability,
    pageUnshareCapability,
    pageViewTokenCapability,
  ].map(withPageCallerCheck),
};

/** The DorkOS Publish key setting, a person's alone (§13). */
export const publishingDomain: CapabilityDomain = {
  name: 'publishing',
  assertDeps: publishingDepsOf,
  capabilities: [
    publishingKeyStatusCapability,
    publishingSetKeyCapability,
    publishingClearKeyCapability,
  ],
};
