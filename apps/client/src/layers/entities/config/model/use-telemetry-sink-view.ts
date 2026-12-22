import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

/** Where usage data goes: the one view every destination change refreshes. */
export const TELEMETRY_SINK_KEY = ['telemetry-destinations'] as const;

/**
 * Where usage data goes on this server, and what the environment decides
 * (DOR-5000). Its `killSwitch` is the one place the client learns that
 * `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED` turned every send off.
 */
export function useTelemetrySinkView() {
  const transport = useTransport();
  return useQuery({
    queryKey: TELEMETRY_SINK_KEY,
    queryFn: () => transport.getTelemetrySinkView(),
    networkMode: 'always',
    retry: false,
  });
}
