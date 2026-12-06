/**
 * The name a link sends, decided the same way for the server's link, the
 * name the app suggests before it, and `dorkos cloud login` (DOR-4991).
 *
 * @module services/core/auth/cloud-link/link-name
 */
import { hostname } from 'node:os';
import {
  defaultDeviceName,
  pickLinkName,
  type LinkName,
  type LinkNameSources,
} from '@dorkos/shared/device-name';

export type { LinkNameSources };

/** This process's default name, made once so the suggestion and the link that follows agree. */
let processDefault: string | undefined;

/**
 * The name a link sends and whether a person chose it: the chosen name, else
 * a kept one a person chose or a plain default, else this process's default.
 * The host name is read here only to compare against, and never sent.
 *
 * @param sources - The chosen name and the kept one.
 */
export function linkNameFor(sources: LinkNameSources): LinkName {
  processDefault ??= defaultDeviceName(process.platform);
  return pickLinkName(sources, hostname(), processDefault);
}
