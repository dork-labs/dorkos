/**
 * "Check for updates" in the header menu.
 *
 * The check and the sidebar card read one source, chosen by how this DorkOS
 * runs. In the Mac or Windows app that is the app's own updater, so a version
 * found here starts downloading and the card shows it. Everywhere else it is
 * the server, which knows what was published for its kind of install.
 *
 * @module features/dashboard-sidebar/ui/context/use-check-for-updates
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ServerConfig } from '@dorkos/shared/types';
import { isNewer } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { configKeys, desktopUpdateInfo, installUpdateInfo } from '@/layers/entities/config';

/** One toast, so a second check replaces the first one's answer. */
const TOAST = { id: 'check-for-updates' };

const COULD_NOT_CHECK = 'Couldn’t check for updates';
const CHECKS_OFF = 'Development build. Update checks are off.';
const HUB_UPDATES_ITSELF = 'DorkOS in the cloud updates itself';

/** Say what the desktop app's own updater found. */
function reportDesktopCheck(check: DesktopUpdateCheck | null): void {
  const { name, subject } = desktopUpdateInfo(window.electronAPI?.platform);
  switch (check?.outcome) {
    case 'up-to-date':
      toast.success(`${subject} is up to date (${check.version})`, TOAST);
      return;
    case 'downloading':
      toast.success(`${name} ${check.version} is available. Downloading it now.`, TOAST);
      return;
    case 'ready':
      toast.success(`${name} ${check.version} is ready. Restart to update.`, TOAST);
      return;
    case 'install-failed':
      toast.error(
        `${name} ${check.version} couldn’t install itself. Download a fresh copy.`,
        TOAST
      );
      return;
    case 'not-ready':
      toast.info(`A new ${name} is still being prepared. Try again in a few minutes.`, TOAST);
      return;
    case 'off':
      toast.info(CHECKS_OFF, TOAST);
      return;
    default:
      toast.error(COULD_NOT_CHECK, TOAST);
  }
}

/** Say what the server knows about newer versions of its kind of install. */
function reportServerCheck(config: ServerConfig | undefined): void {
  if (config?.serverRole === 'hub') {
    toast.success(HUB_UPDATES_ITSELF, TOAST);
    return;
  }
  if (config?.installKind === 'dev') {
    toast.info(CHECKS_OFF, TOAST);
    return;
  }
  // No published version means nobody answered, which is not "up to date".
  if (!config?.latestVersion) {
    toast.error(COULD_NOT_CHECK, TOAST);
    return;
  }
  const { name, subject, instruction } = installUpdateInfo(config);
  if (!isNewer(config.latestVersion, config.version)) {
    toast.success(`${subject} is up to date (${config.version})`, TOAST);
    return;
  }
  const available = `${name} ${config.latestVersion} is available`;
  toast.success(instruction ? `${available}. ${instruction}` : available, TOAST);
}

/** Returns the action behind the header menu's version line. */
export function useCheckForUpdates(): () => Promise<void> {
  const transport = useTransport();
  const queryClient = useQueryClient();

  return useCallback(async () => {
    // The card stays hidden on a hub, so the check must not promise one.
    const known = queryClient.getQueryData<ServerConfig>(configKeys.current());
    const checkDesktopApp = window.electronAPI?.checkForUpdates;
    if (checkDesktopApp && known?.serverRole !== 'hub') {
      toast.loading('Checking for updates…', TOAST);
      reportDesktopCheck(await checkDesktopApp().catch(() => null));
      return;
    }

    // The server keeps its own answer to "what is published" and refreshes it,
    // so asking it again is the check. A desktop shell too old to be asked lands
    // here too: its server answers for the same app. `staleTime: 0` because the
    // app's default would answer a fresh page from memory and ask nobody.
    const config = await queryClient
      .fetchQuery({
        queryKey: configKeys.current(),
        queryFn: () => transport.getConfig(),
        staleTime: 0,
      })
      .catch(() => undefined);
    reportServerCheck(config);
  }, [queryClient, transport]);
}
