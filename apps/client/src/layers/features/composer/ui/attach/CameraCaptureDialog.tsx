import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import {
  Button,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/layers/shared/ui';
import { captureFrame, stopCamera, type CameraFailure } from './camera-capture';

/** Where the camera is: still starting, live, or refused. */
export type CameraState =
  | { status: 'starting' }
  | { status: 'live'; stream: MediaStream }
  | { status: 'failed'; reason: CameraFailure };

/** What the dialog says when the camera did not open. */
const FAILURE_COPY: Record<CameraFailure, string> = {
  blocked: 'Camera access is off. Turn it on in your browser or system settings.',
  missing: 'No camera found.',
  'no-gesture': 'The camera didn’t start. Try again.',
  unsupported: 'This browser can’t use a camera here.',
  failed: 'The camera didn’t start. Try again.',
};

interface CameraCaptureDialogProps {
  /** `null` closes the dialog. */
  camera: CameraState | null;
  /** Close the dialog. The camera is already off when this runs. */
  onClose: () => void;
  /** The photo the person took. */
  onCapture: (file: File) => void;
}

/**
 * The desktop camera: a live preview and one shutter button.
 *
 * It never turns the camera on itself. The stream arrives from the attach
 * menu's Camera row, opened inside the person's click; this only shows it and
 * turns it off — on the shot, on Cancel, on close and on unmount.
 */
export function CameraCaptureDialog({ camera, onClose, onCapture }: CameraCaptureDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [taking, setTaking] = useState(false);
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
    if (!video || taking) return;
    setTaking(true);
    const file = await captureFrame(video);
    setTaking(false);
    // Cancelled while the frame was being saved: the person said no to this photo.
    if (!file || streamRef.current !== stream) return;
    stopCamera(stream);
    onCapture(file);
    onClose();
  };

  return (
    <ResponsiveDialog open={camera !== null} onOpenChange={(open) => !open && close()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Take a photo</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">
            The photo is added to your message.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          {camera?.status === 'failed' ? (
            <p role="alert" className="text-muted-foreground py-6 text-center text-sm">
              {FAILURE_COPY[camera.reason]}
            </p>
          ) : (
            <video
              ref={videoRef}
              aria-label="Camera preview"
              className="bg-muted aspect-video w-full rounded-md object-cover"
              muted
              playsInline
            />
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          {camera?.status !== 'failed' && (
            <Button onClick={() => void take()} disabled={!stream || taking}>
              <Camera className="size-(--size-icon-sm)" aria-hidden />
              Take photo
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
