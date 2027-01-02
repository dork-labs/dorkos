/**
 * Runtime entity — runtime capabilities, feature detection, and visual identity.
 *
 * Exposes hooks for querying which features the active agent backend supports,
 * enabling UI components to gate Claude-specific UI behind capability checks,
 * plus the {@link RuntimeDescriptor} registry that gives every runtime one
 * icon/label/accent identity across all badges, pickers, and session rows.
 *
 * @module entities/runtime
 */
export {
  useRuntimeCapabilities,
  useCapabilitiesForRuntime,
  useCreditsCaveats,
  usePermissionModeLabel,
} from './model/use-runtime-capabilities';
export type { UseRuntimeCapabilitiesOptions } from './model/use-runtime-capabilities';
export { useAccountIdentityGate } from './model/use-account-identity-gate';
export { useAccountWaits, useAgentsWaitingOn } from './model/use-account-waits';
export {
  useRuntimeRequirements,
  useRuntimeReadiness,
  isRuntimeReady,
  selectUnsatisfiedDeps,
  selectRuntimeReadiness,
  selectExpiringSignIn,
  REQUIREMENTS_KEY,
} from './model/use-runtime-requirements';
export type { RuntimeReadiness, ExpiringSignIn } from './model/use-runtime-requirements';
export { useProvisionRuntime } from './model/use-provision-runtime';
export type { UseProvisionRuntime } from './model/use-provision-runtime';
export {
  useStoreRuntimeCredential,
  useDelegateRuntimeLogin,
  useRuntimeKeyStatus,
  useCheckRuntimeCredential,
  runtimeKeyStatusKey,
} from './model/use-credential-connect';
export type {
  UseStoreRuntimeCredential,
  UseDelegateRuntimeLogin,
  UseCheckRuntimeCredential,
  RuntimeKeyPhase,
} from './model/use-credential-connect';
export {
  RUNTIME_DESCRIPTORS,
  PRIMARY_RUNTIME_TYPES,
  SELECTABLE_RUNTIME_TYPES,
  getRuntimeDescriptor,
  runtimeLabel,
} from './config/runtime-descriptors';
export type { RuntimeDescriptor, RuntimeSetupHint } from './config/runtime-descriptors';
export { getLoginCopy } from './config/login-copy';
export type { LoginCopy } from './config/login-copy';
export { RuntimeMark } from './ui/RuntimeMark';
export { RuntimeIdentity } from './ui/RuntimeIdentity';
export { formatRuntimeIdentity, formatModelLabel } from './lib/runtime-identity';
export type { RuntimeIdentityText } from './lib/runtime-identity';
export { settingsForRuntime } from './lib/settings-for-runtime';
export { listRuntimeTypes } from './lib/list-runtime-types';
export {
  PACKAGE_HOOKS_NOT_YET,
  runtimesMissingPackageHooks,
  runsNoPackageHooks,
} from './lib/package-hook-coverage';
export { DependencyInstallHint } from './ui/DependencyInstallHint';
export { CommandTransparencyNote } from './ui/CommandTransparencyNote';
export { RemoteSigninNotice } from './ui/RemoteSigninNotice';
export { KeepItLocalNote } from './ui/KeepItLocalNote';
export {
  creditsContinuationLabel,
  creditsOfferFor,
  creditsWiredFor,
  runsOnCredits,
  creditsTurnedOnFor,
  selectRuntimeSignIn,
  type RuntimeCreditsOffer,
} from './lib/credits-offer';
export { useRuntimeCreditsOffer } from './model/use-runtime-credits-offer';
export { RuntimeSetupDialog, RuntimeSetupPanel } from './ui/RuntimeSetupDialog';
export type {
  RuntimeConnectSlot,
  RuntimeConnectSlotProps,
  RuntimeConnectSuccess,
} from './ui/RuntimeSetupDialog';

export { useSigninPolicy } from './model/use-signin-policy';
export { OwnerSigninAction } from './ui/OwnerSigninAction';
export { AccountSigninIdentity, SignInAgain } from './ui/AccountSigninIdentity';
export { useAccountRowState } from './model/use-account-row-state';
export { useSameLoginAs } from './model/use-same-login';
export { AccountSignin } from './ui/AccountSignin';
export { SigninFailure } from './ui/SigninFailure';
