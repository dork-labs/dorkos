import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Camera, File as FileIcon, Image, Paperclip } from 'lucide-react';
import { cn, isDesktopShell } from '@/layers/shared/lib';
import { useIsTouchOnly } from '@/layers/shared/model';
import {
  ResponsiveDropdownMenu,
  ResponsiveDropdownMenuContent,
  ResponsiveDropdownMenuItem,
  ResponsiveDropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  TOUCH_HIT_AREA,
} from '@/layers/shared/ui';
import { canOpenLiveCamera, openCamera, stopCamera } from './camera-capture';
import { useCameraPresent } from './use-camera-present';
import { CameraCaptureDialog, type CameraState } from './CameraCaptureDialog';

interface AttachMenuProps {
  /** Files the person picked, from any of the three rows. */
  onAttach: (files: File[]) => void;
}

/**
 * Whether the Camera row is offered here, and how it opens.
 *
 * - `capture` — a touch-only device: the OS camera app takes the photo and
 *   hands the page a file. The page never sees a stream.
 * - `live` — a desktop browser, or the desktop app when its shell can arm the
 *   camera for one photo: the page's own capture dialog.
 * - `none` — an older desktop app with no way to arm it, which denies the
 *   camera to every page, and any page with no camera API.
 */
function cameraMode(touchOnly: boolean): 'capture' | 'live' | 'none' {
  const shell = isDesktopShell();
  // The desktop app ignores `capture`, so even a touch screen there uses the dialog.
  if (touchOnly && !shell) return 'capture';
  if (!canOpenLiveCamera()) return 'none';
  if (shell && typeof window.electronAPI?.armCamera !== 'function') return 'none';
  return 'live';
}

/**
 * The composer's paperclip: Files, Photos or Camera (DOR-4220).
 *
 * Each row hands off to the platform's own picker — the file dialog, the photo
 * library, the camera app — so the page sees only the files the person chose.
 * On a desktop browser, Camera opens a small capture dialog instead. The camera
 * turns on only inside the person's click on that row: nothing else in the app
 * can reach it.
 *
 * The Files input sits directly before the trigger on purpose: browser tests
 * find it as the input just before the "Attach file" button.
 */
export function AttachMenu({ onAttach }: AttachMenuProps) {
  const filesRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState<CameraState | null>(null);
  const keepFocusAway = useRef(false);
  const cameraAttempt = useRef(0);
  const mode = cameraMode(useIsTouchOnly());
  // A computer with no camera gets no Camera row (designer, DOR-4220).
  const cameraPresent = useCameraPresent(mode === 'live');

  // A composer that goes away mid-start must not leave the camera on.
  useEffect(() => {
    const attempts = cameraAttempt;
    return () => {
      attempts.current += 1;
    };
  }, []);

  const handlePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length > 0) onAttach(files);
    // Clear it, so picking the same file twice in a row still fires a change.
    event.target.value = '';
  };

  // Runs inside the click on the Camera row, which is what lets the camera
  // start: `openCamera` refuses without a live user activation.
  const startLiveCamera = () => {
    const attempt = ++cameraAttempt.current;
    keepFocusAway.current = true;
    setCamera({ status: 'starting' });
    void openCamera().then((result) => {
      // Closed before the camera came up: turn it straight back off, and do
      // not reopen a dialog the person already dismissed.
      if (attempt !== cameraAttempt.current) {
        if (result.ok) stopCamera(result.stream);
        return;
      }
      setCamera(
        result.ok
          ? { status: 'live', stream: result.stream }
          : { status: 'failed', reason: result.reason }
      );
    });
  };

  const closeCamera = () => {
    cameraAttempt.current += 1;
    setCamera(null);
  };

  return (
    <>
      <input
        ref={photosRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        data-attach="photos"
        onChange={handlePicked}
      />
      {mode === 'capture' && (
        <input
          ref={captureRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          data-attach="camera"
          onChange={handlePicked}
        />
      )}
      <input
        ref={filesRef}
        type="file"
        multiple
        className="hidden"
        data-attach="files"
        onChange={handlePicked}
      />
      <ResponsiveDropdownMenu>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <ResponsiveDropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    TOUCH_HIT_AREA,
                    'focus-ring text-muted-foreground hover:text-foreground flex shrink-0 items-center justify-center rounded-md px-1.5 py-1 transition-colors disabled:opacity-50'
                  )}
                  aria-label="Attach file"
                  aria-haspopup="menu"
                >
                  <Paperclip className="size-(--size-icon-sm)" />
                </button>
              </ResponsiveDropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Attach</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <ResponsiveDropdownMenuContent
          align="start"
          side="top"
          onCloseAutoFocus={(event) => {
            // The capture dialog takes focus; handing it back to the paperclip
            // would pull it out again.
            if (keepFocusAway.current) event.preventDefault();
            keepFocusAway.current = false;
          }}
        >
          <ResponsiveDropdownMenuItem icon={FileIcon} onSelect={() => filesRef.current?.click()}>
            Files
          </ResponsiveDropdownMenuItem>
          <ResponsiveDropdownMenuItem icon={Image} onSelect={() => photosRef.current?.click()}>
            Photos
          </ResponsiveDropdownMenuItem>
          {(mode === 'capture' || (mode === 'live' && cameraPresent)) && (
            <ResponsiveDropdownMenuItem
              icon={Camera}
              onSelect={() =>
                mode === 'capture' ? captureRef.current?.click() : startLiveCamera()
              }
            >
              Camera
            </ResponsiveDropdownMenuItem>
          )}
        </ResponsiveDropdownMenuContent>
      </ResponsiveDropdownMenu>
      {mode === 'live' && (
        <CameraCaptureDialog
          camera={camera}
          onClose={closeCamera}
          onCapture={(file) => onAttach([file])}
        />
      )}
    </>
  );
}
