import type { AgentRuntime } from '@dorkos/shared/agent-runtime';

interface NamedProfileRuntime extends AgentRuntime {
  prepareInferenceProfile(
    id: string,
    cwd: string,
    profileId: string | null,
    continuing?: boolean
  ): (created: boolean) => void;
}

function supportsProfile(runtime: AgentRuntime | undefined): runtime is NamedProfileRuntime {
  return (
    runtime?.type === 'doe' &&
    'prepareInferenceProfile' in runtime &&
    typeof runtime.prepareInferenceProfile === 'function'
  );
}

// A committed runtime row becomes visible before this computer finishes the
// account binding. During that interval no other send can infer a default.
const bindingProfiles = new Set<string>();

function accountConflict() {
  const message = 'This chat can’t use that DorkOS account. Choose another account or chat.';
  return {
    refused: 'ACCOUNT_NOT_ALLOWED' as const,
    message,
    accountError: Object.assign(new Error(message), { project: null, accountId: null }),
  };
}

/** Bind one exact choice alongside the existing runtime winner. */
export async function bindWithProfile(opts: {
  sessionId: string;
  hint: string | undefined;
  personal: boolean;
  creating: boolean;
  cwd: string;
  profileRuntime?: () => AgentRuntime;
  persist: () => Promise<boolean>;
  winner: () => Promise<AgentRuntime>;
}) {
  const { sessionId, hint, personal, creating, cwd } = opts;
  if (bindingProfiles.has(sessionId)) return accountConflict();
  const runtime = opts.profileRuntime?.();
  let confirm: ((created: boolean) => void) | undefined;
  if (hint?.startsWith('doe:')) {
    if (!personal || !supportsProfile(runtime)) return accountConflict();
    try {
      confirm = runtime.prepareInferenceProfile(sessionId, cwd, hint.slice(4));
    } catch {
      return accountConflict();
    }
    bindingProfiles.add(sessionId);
  } else if (supportsProfile(runtime)) {
    try {
      confirm = runtime.prepareInferenceProfile(
        sessionId,
        cwd,
        null,
        !creating && hint === undefined
      );
    } catch {
      return accountConflict();
    }
    bindingProfiles.add(sessionId);
  }
  try {
    const isNewSession = await opts.persist();
    const winner = await opts.winner();
    if (confirm && winner !== runtime) return accountConflict();
    if (!confirm && !isNewSession && bindingProfiles.has(sessionId)) return accountConflict();
    try {
      if (confirm) confirm(isNewSession);
    } catch {
      return accountConflict();
    }
    return { isNewSession, runtime: winner };
  } finally {
    if (confirm) bindingProfiles.delete(sessionId);
  }
}
