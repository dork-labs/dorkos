import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { configKeys } from '@/layers/entities/config';
import { useTransport } from '@/layers/shared/model';

import { browserRegionSignals } from './card-variant';

/**
 * Whether this page is driven by automation. Playwright, WebDriver and the
 * DorkOS agent browser set `navigator.webdriver`; a person's own window does
 * not. A render there must not count as a person seeing the card (ADR
 * 261122-133041). The server's own bars are in `routes/telemetry-card.ts`.
 */
function automated(): boolean {
  return typeof navigator !== 'undefined' && navigator.webdriver === true;
}

/**
 * Tell the server, once per mount, that the per-build sharing card rendered in
 * this window, with this browser's locale and time zone. Nothing is sent from
 * an automated page, and the opt-in card never calls this.
 */
export function useReportCardShown(): void {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || automated()) return;
    sent.current = true;
    void transport
      .reportTelemetryCardShown(browserRegionSignals())
      .then(() => queryClient.invalidateQueries({ queryKey: configKeys.current() }))
      .catch(() => {
        // Not recorded: the card stays owed and shows again on a later launch.
      });
  }, [transport, queryClient]);
}
