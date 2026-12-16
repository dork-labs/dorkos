/**
 * The Transport methods for DorkOS's check on agents' shell commands (DOR-3300).
 *
 * @module shared/lib/transport/shell-check-methods
 */
import type { ShellCheckStatus } from '@dorkos/shared/notification-schemas';
import { createTransportApiClient } from './api-client';

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createShellCheckMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getShellCheckStatus(): Promise<ShellCheckStatus> {
      return (await api.call('system.shell_check', {})) as ShellCheckStatus;
    },

    async continueWithoutShellCheck(): Promise<ShellCheckStatus> {
      return (await api.call('system.continue_without_shell_check', {})) as ShellCheckStatus;
    },
  };
}
