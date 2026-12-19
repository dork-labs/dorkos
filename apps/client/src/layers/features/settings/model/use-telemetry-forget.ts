import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

/** The "Forget this install" row's view, refreshed after every forget. */
const TELEMETRY_FORGET_KEY = ['telemetry-forget'] as const;

/**
 * DorkOS runs on this computer, so `navigator.onLine` says nothing about reaching it. A failed
 * forget shows inline in its dialog, with no toast on top.
 */
const CHANGE_OPTIONS = {
  networkMode: 'always',
  meta: { suppressErrorToast: true },
} as const;

/** Whether "Forget this install" shows, whether a link turns it off, and when it last ran (DOR-5010). */
export function useTelemetryForgetStatus() {
  const transport = useTransport();
  return useQuery({
    queryKey: TELEMETRY_FORGET_KEY,
    queryFn: () => transport.getTelemetryForgetStatus(),
    networkMode: 'always',
    retry: false,
  });
}

/**
 * Forget this install. A refusal resolves as `ok: false`, so the caller reads the answer rather
 * than only the error. The status is refetched whenever the server answered, done or refused.
 */
export function useForgetTelemetryInstall() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    ...CHANGE_OPTIONS,
    mutationFn: () => transport.forgetTelemetryInstall(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TELEMETRY_FORGET_KEY }),
  });
}
