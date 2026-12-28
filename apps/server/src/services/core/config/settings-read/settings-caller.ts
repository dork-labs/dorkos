/**
 * What the settings read says about its caller rather than about this server.
 *
 * @module services/core/config/settings-read/settings-caller
 */
import type { ServerConfig } from '@dorkos/shared/types';

/**
 * The four fields of the settings read that describe the request that asked, worked out by the
 * server from the real request (`routes/config-caller.ts`) and never read from the caller. They
 * tell the app what to offer; nothing decides on them.
 */
export type SettingsCaller = Readonly<
  Required<
    Pick<
      ServerConfig,
      'isLocalCaller' | 'onTrustedConnection' | 'callerRoute' | 'approvalAnswerContext'
    >
  >
>;
