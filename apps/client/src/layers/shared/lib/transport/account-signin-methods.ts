import type {
  DelegateLoginOptions,
  DelegatedLoginResult,
  ClaudeSigninPolicyChange,
  ClaudeSigninPolicyView,
} from '@dorkos/shared/runtime-connect';
import { createTransportApiClient } from './api-client';

/**
 * All identity decisions stay on the server, addressed by registry ID. The
 * sign-in policy goes through the generated API client (DOR-5473).
 */
export function createAccountSigninMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // Sends no body when nothing is pinned. The document names the two runtimes
    // that sign in today; the cast keeps the caller's open `type`.
    async delegateRuntimeLogin(
      type: string,
      options?: DelegateLoginOptions
    ): Promise<DelegatedLoginResult> {
      const pin: { sessionId?: string; accountId?: string } = {};
      if (options?.sessionId !== undefined) pin.sessionId = options.sessionId;
      if (options?.accountId !== undefined) pin.accountId = options.accountId;
      return (await api.call('runtimes.createLogin', {
        path: { type: type as 'claude-code' | 'codex' },
        ...(Object.keys(pin).length ? { body: pin } : {}),
      })) as DelegatedLoginResult;
    },
    // A person-only capability never answers `202`, so the result is the success body.
    getClaudeSigninPolicy: async (): Promise<ClaudeSigninPolicyView> =>
      (await api.call('runtimes.claude_signins', {})) as ClaudeSigninPolicyView,
    async changeClaudeSigninPolicy(input: ClaudeSigninPolicyChange): Promise<{ ok: boolean }> {
      switch (input.action) {
        case 'add-org':
          return (await api.call('runtimes.add_never_use_organization', {
            body: { orgId: input.orgId, label: input.label },
          })) as { ok: boolean };
        case 'remove-org':
          return (await api.call('runtimes.remove_never_use_organization', {
            path: { id: input.orgId },
          })) as { ok: boolean };
        case 'exclude-folder':
          return (await api.call('runtimes.add_never_use_folder', {
            body: { accountId: input.accountId },
          })) as { ok: boolean };
        case 'allow-folder':
          return (await api.call('runtimes.remove_never_use_folder', {
            path: { id: input.accountId },
          })) as { ok: boolean };
        case 'accept':
          return (await api.call('runtimes.confirm_signin', {
            path: { id: input.accountId },
          })) as { ok: boolean };
      }
    },
  };
}
