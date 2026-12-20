import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { configKeys } from '@/layers/entities/config';
import { useTransport } from '@/layers/shared/model';

/** The account-link row's view, refreshed after every change. */
const TELEMETRY_ACCOUNT_LINK_KEY = ['telemetry-account-link'] as const;

/**
 * The stored account-link choice, and whether a yes waits for this computer's next link
 * (DOR-5723). The row reads it to say when a yes starts.
 */
export function useTelemetryAccountLink() {
  const transport = useTransport();
  return useQuery({
    queryKey: TELEMETRY_ACCOUNT_LINK_KEY,
    queryFn: () => transport.getTelemetryAccountLink(),
    networkMode: 'always',
    retry: false,
  });
}

/**
 * Whether the next account link also ties usage data (DOR-5723). Turning it on waits on "Confirm
 * it's you"; turning it off runs at once. The config and the row's view are refetched whenever the
 * change ends, so the switch shows what is stored. A refusal shows inline, with no toast on top.
 */
export function useSetTelemetryAccountLink() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    meta: { suppressErrorToast: true },
    mutationFn: (on: boolean) => transport.setTelemetryAccountLink(on),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: configKeys.current() }),
        queryClient.invalidateQueries({ queryKey: TELEMETRY_ACCOUNT_LINK_KEY }),
      ]),
  });
}
