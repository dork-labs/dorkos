import { useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationUpdateInput,
} from '@dorkos/shared/telemetry-destinations';
import { getActionStepUpShowing, subscribeActionStepUp } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';

/** Where usage data goes: the one view every destination change refreshes. */
export const TELEMETRY_SINK_KEY = ['telemetry-destinations'] as const;

/**
 * What every change here shares. DorkOS runs on this computer, so `navigator.onLine` says nothing
 * about reaching it. Refusals show inline, where the change was asked for, with no toast on top.
 */
const CHANGE_OPTIONS = {
  networkMode: 'always',
  meta: { suppressErrorToast: true },
} as const;

/** Where usage data goes on this server, and what the environment decides (DOR-5000). */
export function useTelemetrySinkView() {
  const transport = useTransport();
  return useQuery({
    queryKey: TELEMETRY_SINK_KEY,
    queryFn: () => transport.getTelemetrySinkView(),
    networkMode: 'always',
    retry: false,
  });
}

/** Refetch the view when a change ends, however it ended. */
function useRefreshOnSettled() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: TELEMETRY_SINK_KEY });
}

/**
 * Add a destination. Waits on "Confirm it's you" when the server holds it. Its input holds typed
 * secrets, so the cache keeps none of it past the form: `gcTime: 0`.
 */
export function useAddTelemetryDestination() {
  const transport = useTransport();
  const onSettled = useRefreshOnSettled();
  return useMutation({
    ...CHANGE_OPTIONS,
    gcTime: 0,
    mutationFn: (input: TelemetryDestinationAddInput) => transport.addTelemetryDestination(input),
    onSettled,
  });
}

/** Rename a destination or turn it on or off. Turning one on may wait on "Confirm it's you". */
export function useUpdateTelemetryDestination() {
  const transport = useTransport();
  const onSettled = useRefreshOnSettled();
  return useMutation({
    ...CHANGE_OPTIONS,
    gcTime: 0,
    mutationFn: (input: TelemetryDestinationUpdateInput) =>
      transport.updateTelemetryDestination(input),
    onSettled,
  });
}

/** Remove a destination and its saved keys. */
export function useRemoveTelemetryDestination() {
  const transport = useTransport();
  const onSettled = useRefreshOnSettled();
  return useMutation({
    ...CHANGE_OPTIONS,
    mutationFn: (id: string) => transport.removeTelemetryDestination(id),
    onSettled,
  });
}

/** Send one test event to one saved destination. Its result stays with the row that asked. */
export function useTestTelemetryDestination() {
  const transport = useTransport();
  return useMutation({
    ...CHANGE_OPTIONS,
    mutationFn: (id: string) => transport.testTelemetryDestination(id),
  });
}

/** Whether usage data also goes to dorkos.ai. Turning it back on waits on "Confirm it's you". */
export function useSetTelemetryBuiltIn() {
  const transport = useTransport();
  const onSettled = useRefreshOnSettled();
  return useMutation({
    ...CHANGE_OPTIONS,
    mutationFn: (alsoSendToDorkos: boolean) =>
      transport.setTelemetryBuiltInDestination(alsoSendToDorkos),
    onSettled,
  });
}

/**
 * Whether a change in flight is waiting on "Confirm it's you". Only the server decides that a
 * change is held, so this reads the sheet rather than guessing from what was pressed.
 *
 * @param pending - Whether this control's own change is in flight.
 */
export function useWaitingOnConfirm(pending: boolean): boolean {
  const showing = useSyncExternalStore(subscribeActionStepUp, getActionStepUpShowing);
  return pending && showing !== null;
}
