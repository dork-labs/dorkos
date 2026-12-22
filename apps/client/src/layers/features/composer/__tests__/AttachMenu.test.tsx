// @vitest-environment jsdom
/**
 * The paperclip offers Files, Photos and Camera (DOR-4220), and the camera
 * turns on only inside the person's own click.
 *
 * Only the edges are faked: `matchMedia` (which device this is), the camera
 * API and `navigator.userActivation` (whether a person's click is live). The
 * menu, the drawer and the dialog are the real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { AttachMenu } from '../ui/attach/AttachMenu';

/** A phone: a coarse pointer, no fine one, a narrow screen. Otherwise a desktop. */
function setDevice(device: 'phone' | 'desktop') {
  const phone = device === 'phone';
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: phone
        ? query.includes('pointer: coarse') || query.includes('max-width')
        : query.includes('any-pointer: fine'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  );
}

/** A camera whose one track records whether it was turned off. */
function fakeCamera() {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

function setUserActivation(isActive: boolean) {
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    value: { isActive },
  });
}

/** The camera API; `devices`, when given, is what `enumerateDevices` lists by kind. */
function setGetUserMedia(
  impl: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
  devices?: MediaDeviceKind[]
) {
  const getUserMedia = vi.fn(impl);
  const enumerateDevices = devices
    ? async () => devices.map((kind) => ({ kind }) as MediaDeviceInfo)
    : undefined;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices },
  });
  return getUserMedia;
}

beforeEach(() => {
  setDevice('desktop');
  setUserActivation(true);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  delete (navigator as { userActivation?: unknown }).userActivation;
  delete (window as { electronAPI?: unknown }).electronAPI;
});

async function openMenu() {
  await userEvent.click(screen.getByRole('button', { name: 'Attach file' }));
}

function input(kind: 'files' | 'photos' | 'camera'): HTMLInputElement | null {
  return document.querySelector(`input[data-attach="${kind}"]`);
}

describe('the attach menu', () => {
  it('offers Files, Photos and Camera on a desktop browser', async () => {
    setGetUserMedia(async () => fakeCamera().stream);
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'Files' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Photos' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Camera' })).toBeInTheDocument();
  });

  it('opens the platform pickers: any file for Files, images for Photos', async () => {
    render(<AttachMenu onAttach={vi.fn()} />);
    const files = input('files')!;
    const photos = input('photos')!;
    expect(files).toHaveAttribute('multiple');
    expect(files).not.toHaveAttribute('accept');
    expect(photos).toHaveAttribute('accept', 'image/*');

    const clicked = vi.spyOn(photos, 'click');
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Photos' }));
    expect(clicked).toHaveBeenCalledOnce();
  });

  it('hands every picked file to the composer, and lets the same file be picked again', () => {
    const onAttach = vi.fn();
    render(<AttachMenu onAttach={onAttach} />);
    const picked = new File(['x'], 'notes.txt', { type: 'text/plain' });
    const files = input('files')!;
    fireEvent.change(files, { target: { files: [picked] } });
    expect(onAttach).toHaveBeenCalledWith([picked]);
    expect(files.value).toBe('');
  });

  it('keeps the Files input right before the paperclip, where browser tests find it', () => {
    render(<AttachMenu onAttach={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Attach file' });
    expect(button.previousElementSibling).toBe(input('files'));
  });

  it('leaves Camera out of an older desktop app that cannot arm the camera', async () => {
    setGetUserMedia(async () => fakeCamera().stream);
    (window as { electronAPI?: unknown }).electronAPI = { getServerPort: () => 4242 };
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Camera' })).not.toBeInTheDocument();
  });
});

describe('the camera in the desktop app', () => {
  it('arms the shell for one photo, then asks for the camera', async () => {
    const order: string[] = [];
    const getUserMedia = setGetUserMedia(async () => {
      order.push('camera');
      return fakeCamera().stream;
    });
    (window as { electronAPI?: unknown }).electronAPI = {
      getServerPort: () => 4242,
      armCamera: async () => (order.push('arm'), true),
    };
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    expect(order).toEqual(['arm', 'camera']);
  });

  it('never asks for the camera when the shell refuses to arm it', async () => {
    const getUserMedia = setGetUserMedia(async () => fakeCamera().stream);
    (window as { electronAPI?: unknown }).electronAPI = {
      getServerPort: () => 4242,
      armCamera: async () => false,
    };
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Camera is off for DorkOS. Turn it on in System Settings.'
    );
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});

describe('the attach menu on a phone', () => {
  it.each([
    ['Files', 'files'],
    ['Photos', 'photos'],
  ] as const)('opens the OS picker for %s from the bottom sheet', async (row, kind) => {
    setDevice('phone');
    render(<AttachMenu onAttach={vi.fn()} />);
    const clicked = vi.spyOn(input(kind)!, 'click');
    // Plain clicks: the drawer's drag handling asks for pointer capture, which
    // jsdom does not have.
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    fireEvent.click(await screen.findByRole('button', { name: row }));
    expect(clicked).toHaveBeenCalledOnce();
  });
});

describe('the camera on a phone', () => {
  it('hands off to the OS camera app and never opens a stream itself', async () => {
    setDevice('phone');
    const getUserMedia = setGetUserMedia(async () => fakeCamera().stream);
    render(<AttachMenu onAttach={vi.fn()} />);
    const capture = input('camera')!;
    expect(capture).toHaveAttribute('capture', 'environment');
    expect(capture).toHaveAttribute('accept', 'image/*');

    const clicked = vi.spyOn(capture, 'click');
    // Plain clicks: the drawer's drag handling asks for pointer capture, which
    // jsdom does not have.
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Camera' }));
    expect(clicked).toHaveBeenCalledOnce();
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});

describe('the camera on a desktop browser', () => {
  it('asks for video only, and only from the person’s click on Camera', async () => {
    const { stream } = fakeCamera();
    const getUserMedia = setGetUserMedia(async () => stream);
    render(<AttachMenu onAttach={vi.fn()} />);
    expect(getUserMedia).not.toHaveBeenCalled();

    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ video: true, audio: false });
    expect(await screen.findByRole('dialog', { name: 'Take a photo' })).toBeInTheDocument();
  });

  it('refuses to start without a live click behind it', async () => {
    setUserActivation(false);
    const getUserMedia = setGetUserMedia(async () => fakeCamera().stream);
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('The camera didn’t start.');
  });

  it('turns the camera off when the person cancels', async () => {
    const { stream, track } = fakeCamera();
    setGetUserMedia(async () => stream);
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Take photo' })).toHaveAttribute(
        'aria-disabled',
        'false'
      )
    );

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(track.stop).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('turns a late camera straight off when the dialog closed before it came up', async () => {
    const { stream, track } = fakeCamera();
    let resolve: (s: MediaStream) => void = () => {};
    setGetUserMedia(() => new Promise<MediaStream>((r) => (resolve = r)));
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    resolve(stream);
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says plainly when the camera is blocked', async () => {
    setGetUserMedia(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Camera is blocked for this page. Allow it in your browser’s site settings.'
    );
    expect(screen.queryByRole('button', { name: 'Take photo' })).not.toBeInTheDocument();
  });

  it('leaves Camera out when the computer has no camera', async () => {
    const getUserMedia = setGetUserMedia(async () => fakeCamera().stream, ['audioinput']);
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: 'Camera' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('menuitem', { name: 'Photos' })).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('offers Camera when the computer lists one', async () => {
    setGetUserMedia(async () => fakeCamera().stream, ['videoinput']);
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Camera' })).toBeInTheDocument();
  });

  it('says it is starting, with focus already on the shutter', async () => {
    setGetUserMedia(() => new Promise<MediaStream>(() => {}));
    render(<AttachMenu onAttach={vi.fn()} />);
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Camera' }));
    expect(await screen.findByText('Starting camera…')).toBeInTheDocument();
    const shutter = screen.getByRole('button', { name: 'Take photo' });
    await waitFor(() => expect(shutter).toHaveFocus());
    expect(shutter).toHaveAttribute('aria-disabled', 'true');
  });
});
