import type { ComputerTransport } from '@dorkos/shared/transport-computers';
import {
  ComputerStatusSchema,
  ComputerSessionSchema,
  ComputerControlLeaseSchema,
  ComputerFrameSchema,
} from '@dorkos/shared/computer-schemas';
import { createTransportApiClient } from './api-client';

/** Bind computer operations to the current authenticated DorkOS server. */
export function createComputerMethods(baseUrl: string, clientId: () => string): ComputerTransport {
  const api = createTransportApiClient(baseUrl);
  // Every computer call names this window in its own `X-Client-Id` header.
  const own = () => ({ headers: { 'X-Client-Id': clientId() } });
  return {
    getComputer: async () =>
      ComputerStatusSchema.parse(await api.call('computers.get_status', own())),
    createComputer: async () =>
      ComputerStatusSchema.parse(await api.call('computers.create', own())),
    startComputer: async () => ComputerStatusSchema.parse(await api.call('computers.start', own())),
    stopComputer: async () => ComputerStatusSchema.parse(await api.call('computers.stop', own())),
    signInComputer: async () =>
      ComputerStatusSchema.parse(await api.call('computers.open_sign_in_window', own())),
    createComputerSession: async () =>
      ComputerSessionSchema.parse(await api.call('computers.start_chat', own())),
    acquireComputerControl: async () =>
      ComputerControlLeaseSchema.parse(await api.call('computers.take_control', own())),
    releaseComputerControl: async (leaseId) => {
      await api.call('computers.return_control', { ...own(), body: { leaseId } });
    },
    sendComputerInput: async (input) => {
      await api.call('computers.send_input', { ...own(), body: input });
    },
    getComputerFrame: async () =>
      ComputerFrameSchema.parse(await api.call('computers.get_frame', own())),
  };
}
