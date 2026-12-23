/**
 * How the published-page capabilities class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit.
 *
 * @module services/core/capabilities/declarations/page-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The page and publishing-key capabilities (spec publish-and-share §8.5), each with what it returns. */
export const PAGE_READS: Readonly<Record<string, DorkosToolRead>> = {
  // A page marks when a turn that read outside words saved a version of it.
  'page.list': 'self',
  'page.get': 'self',
  // The open log answers only how each opener got in and the owner's own list addresses, and
  // only to the app's screen: no agent tool reads it.
  'page.opens': 'local',
  // The owner's view answers only an address and whether the copy matches; the page's own words
  // stay behind the address, for the owner's screen. It is the owner's alone: no agent tool reads it.
  'page.view_token': 'local',
  // A preview names files in a folder the caller may already read, and the writes answer the
  // page the caller just saved. The key doors are a person's alone and never answer the key.
  'page.preview': 'local',
  'page.publish': 'local',
  'page.update': 'local',
  'page.take_down': 'local',
  'page.share_password': 'local',
  'page.share_link': 'local',
  'page.list_add': 'local',
  'page.new_password': 'local',
  'page.unshare': 'local',
  'publishing.key_status': 'local',
  'publishing.set_key': 'local',
  'publishing.clear_key': 'local',
};
