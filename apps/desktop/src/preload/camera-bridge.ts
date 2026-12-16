import { ipcRenderer } from 'electron';

/** IPC channel the Camera row arms on (mirrors `ARM_CAMERA_CHANNEL` in main/permissions/camera-arm.ts). */
const ARM_CAMERA_CHANNEL = 'camera:arm';

/**
 * Arm the camera for one photo (DOR-4220). Call inside the person's click on
 * the composer's Camera row, then call `getUserMedia({ video: true })` at once.
 *
 * Resolves `true` once the shell will let the next camera request through, and
 * `false` when it will not: the system said no, or the caller is not the app's
 * own main frame. The shell spends the arm on the next `media` request, granted
 * or not, and lets it lapse after a few seconds.
 */
export const armCamera = (): Promise<boolean> => ipcRenderer.invoke(ARM_CAMERA_CHANNEL);
