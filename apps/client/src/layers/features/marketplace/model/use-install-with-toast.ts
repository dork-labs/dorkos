/**
 * Reusable install-with-toast hook for marketplace package installs.
 *
 * Wraps `useInstallPackage` from the marketplace entity and automatically
 * fires sonner toasts at each lifecycle stage:
 *
 * - **Pending**: a loading spinner toast while the HTTP request is in-flight.
 * - **Success**: replaces the loading toast with a success confirmation.
 * - **Error**: replaces the loading toast with an error message.
 *
 * The toast lifecycle is driven by **per-call mutation callbacks** (not
 * effects). Sonner's `{ id }` option is used to replace the same toast
 * in-place rather than dismiss-then-show, so the user sees a single toast
 * transition from loading → success/error.
 *
 * This avoids the effect-replay and `reset()`-race pitfalls of the previous
 * effect-driven implementation. The hook state (`isPending`, `isSuccess`,
 * etc.) is NOT read or reset inside any effect — consumers that need to
 * react to success (e.g. closing a dialog) should use `mutateAsync` with
 * try/catch in their click handler instead of watching `install.isSuccess`.
 *
 * NOTE: A "Configure secrets" action on the success toast is planned but
 * deferred until the `/settings/secrets` route is registered in `router.tsx`.
 *
 * @module features/marketplace/model/use-install-with-toast
 */
import { useCallback } from 'react';
import { toast } from 'sonner';

import { humanizePackageName } from '@/layers/shared/lib';
import { useAppStore, useOpenConnections } from '@/layers/shared/model';
import { useInstallPackage, type InstallPackageArgs } from '@/layers/entities/marketplace';
import type { InstallResult } from '@dorkos/shared/marketplace-schemas';
import { adapterBridge } from '../lib/adapter-bridge';
import { hasAuditFinding } from '../lib/audit-findings';

/**
 * Format an install error for a sonner toast message.
 */
function formatInstallError(err: unknown, label: string): string {
  if (err instanceof Error) return `Couldn’t install ${label}: ${err.message}`;
  return `Couldn’t install ${label}. Try again.`;
}

/**
 * The success-toast options for one install. Two package types carry a
 * follow-through action; the rest install to a plain confirmation:
 *
 * - A **Shape** is staged, not activated, so its toast carries an "Apply…"
 *   action that opens the Shape switcher landed on the just-installed Shape
 *   (highlighted, never auto-applied).
 * - An **adapter** just became something on the Connections page, so its toast
 *   links there: the seam between the marketplace word ("adapter") and the
 *   user word ("connection"), said out loud (ADR 260804-021140).
 *
 * @param result - The install outcome (its `type` and `adapterType` decide the action).
 * @param toastId - The loading toast id to replace in place.
 * @param openConnections - Navigates to the Connections page.
 */
function successToastOptions(
  result: InstallResult,
  toastId: string | number,
  openConnections: () => void
) {
  // An install can land and still leave something undone — most often its npm
  // libraries, which warn rather than fail so the package's own files are not
  // rolled back over a missing npm (DOR-1341). The note has to reach the
  // person, or "Installed" quietly overstates what happened.
  const description = result.warnings.length > 0 ? result.warnings.join(' ') : undefined;
  if (result.type === 'shape') {
    return {
      id: toastId,
      description,
      action: {
        label: 'Apply…',
        onClick: () => useAppStore.getState().openShapeSwitcherToShape(result.packageName),
      },
    };
  }
  const bridge = adapterBridge(result.type, result.manifest?.adapterType);
  if (bridge) {
    return {
      id: toastId,
      description,
      action: {
        label: 'Open Connections',
        onClick: () => openConnections(),
      },
    };
  }
  return { id: toastId, description };
}

/**
 * The toast an install that landed replaces its loading toast with: a success,
 * or a warning when npm's audit found known problems in its libraries
 * (DOR-2395), so that note is not shown under a success check mark.
 *
 * @param result - The install outcome.
 * @internal Exported for the dev playground's install-result showcase.
 */
export function landedToast(result: InstallResult): typeof toast.success {
  return hasAuditFinding(result.warnings) ? toast.warning : toast.success;
}

/**
 * Wraps `useInstallPackage` with automatic sonner toast notifications.
 *
 * Returns the same mutation object as `useInstallPackage` with `mutate` and
 * `mutateAsync` overridden to fire loading/success/error toasts. All other
 * mutation state (`isPending`, `isSuccess`, `data`, `error`, etc.) is
 * passed through unchanged.
 *
 * The per-call callbacks run **in addition to** the hook-level `onSuccess`
 * callback in `useInstallPackage`, so TanStack Query cache invalidation
 * still fires correctly.
 *
 * Consumers that need to close a dialog or navigate on success should use
 * `mutateAsync` with try/catch rather than watching `install.isSuccess` in
 * an effect — this keeps control flow explicit and avoids hook-state races.
 *
 * @example
 * ```tsx
 * function InstallButton({ name }: { name: string }) {
 *   const install = useInstallWithToast();
 *
 *   async function handleClick() {
 *     try {
 *       await install.mutateAsync({ name });
 *       // Success path — toast already fired.
 *     } catch {
 *       // Error path — toast already fired.
 *     }
 *   }
 *
 *   return (
 *     <button disabled={install.isPending} onClick={handleClick}>
 *       Install
 *     </button>
 *   );
 * }
 * ```
 */
export function useInstallWithToast() {
  const install = useInstallPackage();
  const openConnections = useOpenConnections();
  const { mutate: baseMutate, mutateAsync: baseMutateAsync } = install;

  const mutate = useCallback(
    (args: InstallPackageArgs) => {
      const label = humanizePackageName(args.name);
      const toastId = toast.loading(`Installing ${label}…`);
      baseMutate(args, {
        onSuccess: (result) => {
          landedToast(result)(
            `Installed ${label}`,
            successToastOptions(result, toastId, openConnections)
          );
        },
        onError: (err) => {
          toast.error(formatInstallError(err, label), { id: toastId });
        },
      });
    },
    [baseMutate, openConnections]
  );

  const mutateAsync = useCallback(
    async (args: InstallPackageArgs): Promise<InstallResult> => {
      const label = humanizePackageName(args.name);
      const toastId = toast.loading(`Installing ${label}…`);
      try {
        const result = await baseMutateAsync(args);
        landedToast(result)(
          `Installed ${label}`,
          successToastOptions(result, toastId, openConnections)
        );
        return result;
      } catch (err) {
        toast.error(formatInstallError(err, label), { id: toastId });
        throw err;
      }
    },
    [baseMutateAsync, openConnections]
  );

  return { ...install, mutate, mutateAsync };
}
