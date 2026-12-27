import { z } from 'zod';
import type { LocalBrowserTransport } from '@dorkos/shared/transport-local-browser';
import {
  LocalBrowserCapabilitiesSchema,
  LocalBrowserPersonStateSchema,
  LocalBrowserProfileSchema,
  LocalBrowserStateSchema,
} from '@dorkos/shared/local-browser';
import { YourBrowserScanSchema } from '@dorkos/shared/your-browser';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';
import { fetchJSON } from './http-client';
import { createBrowserViewerMethods } from './browser-viewer-methods';
import { resolveStableClientId } from './client-id';

/** What clearing sign-ins or deleting a profile answers once it is done. */
const RemovedSchema = z.object({ success: z.literal(true) });

/**
 * Local browser human controls, using the same authenticated origin as every app action.
 * Documented calls go through the generated API client (DOR-5473).
 */
export function createLocalBrowserMethods(
  baseUrl: string,
  clientId: () => string = resolveStableClientId
): LocalBrowserTransport {
  const api = createTransportApiClient(baseUrl);
  /** The chat a call acts on, left out for Your browser. */
  const chat = (sessionId?: string | null) => ({ sessionId: sessionId ?? undefined });
  const selected = (path: string, sessionId?: string | null) =>
    sessionId == null ? path : `${path}?sessionId=${encodeURIComponent(sessionId)}`;
  return {
    ...createBrowserViewerMethods(baseUrl, clientId),
    // Stays hand-written: it asks the browser not to cache the answer (DOR-5473).
    scanYourBrowsers: async () =>
      YourBrowserScanSchema.parse(
        await fetchJSON(baseUrl, '/your-browser/profile-scans', {
          method: 'POST',
          body: '{}',
          cache: 'no-store',
        })
      ),
    // Stays hand-written: it sends its own viewer headers and asks for no cache (DOR-5473).
    getLocalBrowserState: async (sessionId, viewer) =>
      LocalBrowserPersonStateSchema.parse(
        await fetchJSON(baseUrl, `/local-browser${selected('/state', sessionId)}`, {
          cache: 'no-store',
          headers: viewer
            ? {
                'X-Client-Id': clientId(),
                'X-Viewer-Id': viewer.viewerId,
                'X-Viewer-Nonce': viewer.nonce,
              }
            : undefined,
        })
      ),
    getLocalBrowserHandoffState: async () =>
      LocalBrowserPersonStateSchema.parse(await api.call('local-browser.get_handoff_state', {})),
    getLocalBrowserCapabilities: async () =>
      LocalBrowserCapabilitiesSchema.parse(await api.call('local-browser.get_modes', {})),
    // The list comes in pages (DOR-4982); the browser panel shows it whole.
    listLocalBrowserProfiles: async () => {
      type Page = { profiles: unknown[]; nextCursor: string | null };
      // A capability's answer types a person's-yes wait beside the page; a read never waits.
      const read = async (cursor?: string) =>
        (await api.call('local-browser.list_profiles', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as Page;
      const { rows } = await readAllPages(read, (page) => page.profiles, '/local-browser/profiles');
      return { profiles: rows.map((profile) => LocalBrowserProfileSchema.parse(profile)) };
    },
    bindLocalBrowserProfile: async (id, agentId, sessionId) =>
      LocalBrowserProfileSchema.parse(
        await api.call('localBrowser.createProfilesAgents', {
          path: { id },
          query: { sessionId },
          body: { agentId },
        })
      ),
    // The route names the agent in the path and reads no chat.
    unbindLocalBrowserProfile: async (id, agentId) =>
      LocalBrowserProfileSchema.parse(
        await api.call('local-browser.stop_profile_share', { path: { id, agentId } })
      ),
    forgetLocalBrowserSignIns: async (id) =>
      RemovedSchema.parse(
        await api.call('local-browser.forget_sign_ins', { path: { id: id ?? 'default' } })
      ),
    deleteLocalBrowserProfile: async (id) =>
      RemovedSchema.parse(await api.call('local-browser.delete_profile', { path: { id } })),
    openLocalBrowser: async (input) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.open_window', { body: input })
      ),
    selectLocalBrowserTab: async (id, sessionId) =>
      LocalBrowserStateSchema.parse(
        await api.call('local-browser.select_tab', { path: { id }, query: chat(sessionId) })
      ),
    navigateLocalBrowser: async (url, options) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.navigate', {
          query: chat(options?.sessionId),
          body: options?.httpFallback ? { url, httpFallback: true } : { url },
        })
      ),
    stepLocalBrowserHistory: async (direction, sessionId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.step_history', {
          query: chat(sessionId),
          body: { direction },
        })
      ),
    takeOverLocalBrowser: async (sessionId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.take_over', { query: chat(sessionId) })
      ),
    pauseLocalBrowser: async (sessionId) =>
      LocalBrowserStateSchema.parse(
        await api.call('local-browser.pause', { query: chat(sessionId) })
      ),
    resumeLocalBrowser: async (sessionId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.resume', { query: chat(sessionId) })
      ),
    disconnectLocalBrowser: async (sessionId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.disconnect', { query: chat(sessionId) })
      ),
    signInLocalBrowser: async (input, sessionId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.open_sign_in_window', { query: chat(sessionId), body: input })
      ),
    finishLocalBrowserSignIn: async (handoffId, sessionId) => {
      await api.call('local-browser.finish_sign_in', {
        query: chat(sessionId),
        body: handoffId ? { handoffId } : {},
      });
    },
    handBackLocalBrowser: async (handoffId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.hand_back', { body: { handoffId } })
      ),
    stopLocalBrowserHandoff: async (handoffId) =>
      LocalBrowserPersonStateSchema.parse(
        await api.call('local-browser.stop_handoff', { body: { handoffId } })
      ),
  };
}
