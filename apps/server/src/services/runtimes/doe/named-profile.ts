import { z } from 'zod';
import type { ModelDescriptor } from '@dorkos/doe';
import { DoeInferenceConfigSchema, type DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { isDoeProfileId } from '@dorkos/shared/runtime-connect';
import type { readProfiles } from './credentials.js';
import { doeCredentialId } from '../connect/doe-credentials.js';
import { canonicalDoeCwd, type DoeSessionRecord, type DoeSessionStore } from './session-store.js';

const keyRevision = z.uuid({ version: 'v4' });
const unavailable =
  'This chat’s DorkOS account is unavailable. Start a new chat to choose another.';

function registered(read: typeof readProfiles, id: string): DoeInferenceConfig {
  const profiles = read();
  if (!isDoeProfileId(id) || !profiles || !Object.hasOwn(profiles, id))
    throw new Error(unavailable);
  const result = DoeInferenceConfigSchema.safeParse(profiles[id]);
  if (!result.success) throw new Error(unavailable);
  const config = result.data;
  const prefix = `file:${doeCredentialId(config.endpoint, id)}-`;
  if (
    config.source !== 'api-key' ||
    !config.credentialRef?.startsWith(prefix) ||
    !keyRevision.safeParse(config.credentialRef.slice(prefix.length)).success
  )
    throw new Error(unavailable);
  return config;
}

// The catalog can refresh the two token limits. The key, endpoint and model stay pinned.
function sameSelection(left: DoeInferenceConfig, right: DoeInferenceConfig) {
  return (
    left.credentialRef === right.credentialRef &&
    left.source === right.source &&
    left.endpoint === right.endpoint &&
    left.credentialEndpoint === right.credentialEndpoint &&
    left.provider === right.provider &&
    left.protocol === right.protocol &&
    left.model === right.model
  );
}

/** A plain turn hint cannot establish a named bill. A retired binding cannot fall back. */
export function verifyProfile(read: typeof readProfiles, record: DoeSessionRecord, hint?: string) {
  const id = record.session.accountId;
  if (id === undefined && !hint?.startsWith('doe:')) return;
  if (id === undefined || (hint !== undefined && hint !== `doe:${id}`))
    throw new Error(unavailable);
  const frozen = DoeInferenceConfigSchema.safeParse(record.inference);
  if (!frozen.success || !sameSelection(registered(read, id), frozen.data))
    throw new Error(unavailable);
}

/** Recheck the original payer even if the asynchronous key read fails during a relink. */
export function withProfileCheck(model: ModelDescriptor, verify: () => void): ModelDescriptor {
  return {
    ...model,
    credentials: async (signal: AbortSignal) => {
      verify();
      try {
        return await model.credentials(signal);
      } finally {
        verify();
      }
    },
  };
}

/** Capture before runtime binding. A losing first send can only confirm the same winner. */
export function prepareProfile(
  sessions: DoeSessionStore,
  read: typeof readProfiles,
  id: string,
  cwd: string,
  profileId: string | null,
  continuing = false
) {
  const existing = sessions.get(id);
  if (profileId === null) {
    if (existing?.session.accountId !== undefined && !continuing) throw new Error(unavailable);
    if (!existing) {
      const pending = sessions.reserveSelection(id, { cwd, profile: null });
      if (pending.selection.profile !== null || pending.selection.cwd !== canonicalDoeCwd(cwd))
        throw new Error(unavailable);
    }
    return () => {
      if (sessions.get(id)?.session.accountId !== undefined && !continuing)
        throw new Error(unavailable);
    };
  }
  const selected = registered(read, profileId);
  const check = (record: DoeSessionRecord) => verifyProfile(read, record, `doe:${profileId}`);
  if (existing) {
    check(existing);
    return () => check(sessions.get(id)!);
  }
  const pending = sessions.reserveSelection(id, {
    cwd,
    profile: { id: profileId, inference: { ...selected } },
  });
  const frozen = DoeInferenceConfigSchema.safeParse(pending.selection.profile?.inference);
  if (
    pending.selection.cwd !== canonicalDoeCwd(cwd) ||
    pending.selection.profile?.id !== profileId ||
    !frozen.success ||
    !sameSelection(frozen.data, selected)
  )
    throw new Error(unavailable);
  return (created: boolean) => {
    if (!sameSelection(registered(read, profileId), frozen.data)) throw new Error(unavailable);
    if (!created && pending.fresh) {
      // This attempt did not create the already-bound runtime. Its new intent
      // cannot retroactively claim a legacy/default first writer.
      sessions.abandonSelection(id, pending.selection);
      throw new Error(unavailable);
    }
    sessions.ensure(id, { cwd, model: frozen.data.model }, pending.selection.profile!);
    check(sessions.get(id)!);
  };
}
