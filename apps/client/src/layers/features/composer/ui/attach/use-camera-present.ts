import { useEffect, useState } from 'react';

/**
 * Whether this computer has a camera, so the attach menu can leave Camera out
 * when there is none (designer, DOR-4220).
 *
 * `enumerateDevices()` names the KIND of each device before anyone grants
 * access, so this asks nothing and turns nothing on. It is read again whenever
 * a device is plugged in or out.
 *
 * Answers `true` while unknown, and when the browser cannot say: hiding a
 * working camera is worse than a "No camera found." the dialog can still show.
 *
 * @param enabled - Only ask when the menu would offer the live camera.
 */
export function useCameraPresent(enabled: boolean): boolean {
  const [present, setPresent] = useState(true);

  useEffect(() => {
    const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!enabled || typeof devices?.enumerateDevices !== 'function') return;
    let live = true;
    const read = () => {
      devices
        .enumerateDevices()
        .then((list) => {
          if (live) setPresent(list.some((device) => device.kind === 'videoinput'));
        })
        .catch(() => {
          if (live) setPresent(true);
        });
    };
    read();
    devices.addEventListener?.('devicechange', read);
    return () => {
      live = false;
      devices.removeEventListener?.('devicechange', read);
    };
  }, [enabled]);

  return present;
}
