/**
 * App banner widget — the single global banner slot that sits below the app
 * header, plus the priority-ranked descriptors that feed it. Renders one standing
 * banner at a time (critical > warning > info > neutral), never a stack.
 *
 * @module widgets/app-banner
 */
export { AppBannerSlot } from './ui/AppBannerSlot';
export { AppOutdatedBar } from './ui/AppOutdatedBar';
export { useAppBanners } from './model/use-app-banners';
export { useSigninRecoveryToast } from './model/use-signin-recovery-toast';
export {
  MemoryProviderBenchedBanner,
  type MemoryProviderBenchedBannerProps,
} from './ui/MemoryProviderBenchedBanner';
export { RuntimeSigninBanner, type RuntimeSigninBannerProps } from './ui/RuntimeSigninBanner';
/** @internal Exported for the app-shell placement regression test only. */
export { BANNER_PRIORITY, type BannerDescriptor } from './model/banner-descriptor';
