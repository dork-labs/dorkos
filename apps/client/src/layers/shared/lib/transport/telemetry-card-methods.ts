/**
 * The Transport method for the first-run sharing card's report (ADR
 * 261122-133041, `POST /api/sharing-card/shown`).
 *
 * @module shared/lib/transport/telemetry-card-methods
 */
import { SHARING_CARD_KEY_HEADER, type CardShownResult } from '@dorkos/shared/telemetry-card';
import type { ChannelNotice, RegionSignals } from '@dorkos/shared/telemetry-consent';
import { createTransportApiClient } from './api-client';

/**
 * The desktop app's per-launch sharing-card key, or `null` outside the desktop
 * app's own window. Without it (or the person signed in) the server records
 * nothing (`routes/telemetry-card.ts`).
 */
async function desktopCardKey(): Promise<string | null> {
  try {
    if (typeof window === 'undefined') return null;
    return (await window.electronAPI?.getSharingCardKey?.()) ?? null;
  } catch {
    return null;
  }
}

/**
 * The method.
 *
 * @param baseUrl - The API's base URL.
 */
export function createTelemetryCardMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async reportTelemetryCardShown(browser: RegionSignals): Promise<ChannelNotice | null> {
      const key = await desktopCardKey();
      const result = await api.call('telemetry.cardShown', {
        body: { timeZone: browser.timeZone ?? null, locale: browser.locale ?? null },
        ...(key ? { headers: { [SHARING_CARD_KEY_HEADER]: key } } : {}),
      });
      return (result as CardShownResult).channelNotice;
    },
  };
}
