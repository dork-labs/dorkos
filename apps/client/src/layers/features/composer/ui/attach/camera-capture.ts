/**
 * The desktop camera's moving parts, kept out of the dialog so each rule has one
 * home and one test.
 *
 * **Only a person starts the camera.** {@link openCamera} refuses to run unless
 * the page holds a live user activation — the browser sets that only for a real
 * click or key press, and no script can fake it. The one caller is the Camera
 * row of the composer's attach menu; no agent tool, canvas route, widget action
 * or mini-app API reaches it (DOR-4220).
 *
 * @module features/composer/ui/attach/camera-capture
 */

/** Why the camera did not open, in the words the dialog shows. */
export type CameraFailure = 'blocked' | 'missing' | 'no-gesture' | 'unsupported' | 'failed';

/** The outcome of {@link openCamera}. */
export type CameraOpenResult =
  { ok: true; stream: MediaStream } | { ok: false; reason: CameraFailure };

/**
 * Whether this page can show a live camera at all: a secure context with
 * `getUserMedia`. On a phone the composer never asks — it hands the OS camera
 * app a `capture` input instead, and the page never sees a stream.
 */
export function canOpenLiveCamera(): boolean {
  return (
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/**
 * Whether the page is inside a person's click or key press right now.
 *
 * `navigator.userActivation` is missing in a few older engines; there we fall
 * back to the browser's own rule (it refuses a prompt nobody asked for) rather
 * than lock a person out of their camera.
 */
function hasUserActivation(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation;
  return activation ? activation.isActive : true;
}

/** Map a `getUserMedia` rejection to what the person is told. */
function failureOf(error: unknown): CameraFailure {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing';
  return 'failed';
}

/**
 * Turn the camera on, video only, for one photo.
 *
 * Never asks for the microphone. Never resolves `ok` without a person's live
 * click behind it. The caller owns the stream and must {@link stopCamera} it.
 */
export async function openCamera(): Promise<CameraOpenResult> {
  if (!canOpenLiveCamera()) return { ok: false, reason: 'unsupported' };
  if (!hasUserActivation()) return { ok: false, reason: 'no-gesture' };
  try {
    // The desktop app denies the camera to every page unless this click arms
    // it for one request (`apps/desktop/src/main/permissions/camera-arm.ts`).
    // A browser has no such call; its own prompt is the gate there.
    const armCamera = typeof window === 'undefined' ? undefined : window.electronAPI?.armCamera;
    if (armCamera && !(await armCamera())) return { ok: false, reason: 'blocked' };
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    return { ok: true, stream };
  } catch (error) {
    return { ok: false, reason: failureOf(error) };
  }
}

/** Turn every track off, so the camera light goes out. Safe on `null`. */
export function stopCamera(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/** The file name a photo gets: `photo-2026-12-16-131500.jpg`, local time. */
export function photoFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `photo-${date}-${time}.jpg`;
}

/**
 * Draw the video's current frame and hand it back as a JPEG `File`, or `null`
 * when there is no frame yet (the camera is still warming up).
 */
export async function captureFrame(video: HTMLVideoElement): Promise<File | null> {
  const { videoWidth: width, videoHeight: height } = video;
  if (!width || !height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(video, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9)
  );
  return blob ? new File([blob], photoFileName(), { type: 'image/jpeg' }) : null;
}
