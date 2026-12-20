import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { cn, isDesktopShell } from '@/layers/shared/lib';
import {
  Button,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  usePrefersReducedMotion,
} from '@/layers/shared/ui';
import { captureFrame, stopCamera, type CameraFailure } from './camera-capture';

/** Where the camera is: still starting, live, or refused. */
export type CameraState =
  | { status: 'starting' }
  | { status: 'live'; stream: MediaStream }
  | { status: 'failed'; reason: CameraFailure };

/** How long the preview flashes when a photo is taken. */
const FLASH_MS = 100;

/**
 * What the dialog says when the camera did not open.
 *
 * A blocked camera is turned back on in a different place in the desktop app
 * (System Settings) than in a browser (the site's settings), so it says which.
 */
function failureCopy(reason: CameraFailure): string {
  switch (reason) {
    case 'blocked':
      return isDesktopShell()
        ? 'Camera is off for DorkOS. Turn it on in System Settings.'
        : 'Camera is blocked for this page. Allow it in your browser’s site settings.';
    case 'missing':
      return 'No camera found.';
    case 'unsupported':
      return 'This browser can’t use a camera here.';
    default:
      return 'The camera didn’t start. Try again.';
  }
}

interface CameraCaptureDialogProps {
  /** `null` closes the dialog. */
  camera: CameraState | null;
  /** Close the dialog. The camera is already off when this runs. */
  onClose: () => void;
  /** The photo the person took. */
  onCapture: (file: File) => void;
}

/**
 * The desktop camera: a live preview and one round shutter.
 *
 * It never turns the camera on itself. The stream arrives from the attach
 * menu's Camera row, opened inside the person's click; this only shows it and
 * turns it off — on the shot, on Cancel, on close and on unmount.
 *
 * The preview is mirrored, as a front camera's always is; the photo is not.
 * Focus starts on the shutter, so Space or Enter takes the photo and Esc
 * cancels. A taken photo flashes the preview for 100ms, or skips the flash
 * under reduced motion, then the dialog closes and the photo joins the message.
 */
export function CameraCaptureDialog({ camera, onClose, onCapture }: CameraCaptureDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shutterRef = useRef<HTMLButtonElement>(null);
  const [taking, setTaking] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const stream = camera?.status === 'live' ? camera.stream : null;
  // The stream on screen now, for a shot that finishes after a Cancel.
  const streamRef = useRef(stream);
  useEffect(() => {
    streamRef.current = stream;
  }, [stream]);

  useEffect(() => {
    const video = videoRef.current;
    if (video && stream) {
      video.srcObject = stream;
      void video.play().catch(() => {});
    }
    return () => stopCamera(stream);
  }, [stream]);

  const close = () => {
    stopCamera(stream);
    onClose();
  };

  const take = async () => {
    const video = videoRef.current;
    if (!video || !stream || taking) return;
    setTaking(true);
    const file = await captureFrame(video);
    // Cancelled while the frame was being saved: the person said no to this photo.
    if (!file || streamRef.current !== stream) {
      setTaking(false);
      return;
    }
    const finish = () => {
      setFlashing(false);
      setTaking(false);
      stopCamera(stream);
      onCapture(file);
      onClose();
    };
    if (reducedMotion) {
      finish();
      return;
    }
    setFlashing(true);
    window.setTimeout(finish, FLASH_MS);
  };

  const ready = stream !== null && !taking;

  return (
    <ResponsiveDialog open={camera !== null} onOpenChange={(open) => !open && close()}>
      <ResponsiveDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          shutterRef.current?.focus();
        }}
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Take a photo</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">
            The photo is added to your message.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          {camera?.status === 'failed' ? (
            <p role="alert" className="text-muted-foreground py-6 text-center text-sm">
              {failureCopy(camera.reason)}
            </p>
          ) : (
            <div className="bg-muted relative aspect-video w-full overflow-hidden rounded-md">
              <video
                ref={videoRef}
                aria-label="Camera preview"
                className="size-full -scale-x-100 object-cover"
                muted
                playsInline
              />
              {camera?.status === 'starting' && (
                <p className="text-muted-foreground absolute inset-0 flex items-center justify-center text-sm">
                  Starting camera…
                </p>
              )}
              <div
                aria-hidden
                data-testid="camera-flash"
                className={cn(
                  'bg-background pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-100',
                  flashing && 'opacity-100'
                )}
              />
            </div>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="items-center">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          {camera?.status !== 'failed' && (
            <Button
              ref={shutterRef}
              aria-label="Take photo"
              aria-disabled={!ready}
              onClick={() => void take()}
              className="size-14 rounded-full p-0"
            >
              <Camera className="size-(--size-icon-md)" aria-hidden />
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
