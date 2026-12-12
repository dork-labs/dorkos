/**
 * Extensions feature — third-party extension lifecycle and settings UI.
 *
 * Provides the `ExtensionProvider` context that loads compiled extensions on
 * mount, `useExtensions()` for consuming extension state, `ExtensionLoader`
 * for the fetch-import-activate lifecycle, and `createExtensionAPI()` for
 * constructing per-extension API objects wrapping host primitives.
 *
 * @module features/extensions
 */
export { ExtensionProvider, useExtensions } from './model/extension-context';
export { createExtensionEventBridge } from './model/extension-event-bridge';
export type { ExtensionAPIDeps } from './model/types';
export { ExtensionsSettingsTab } from './ui/ExtensionsSettingsTab';
export { ForwardConsentHost } from './ui/ForwardConsentHost';
