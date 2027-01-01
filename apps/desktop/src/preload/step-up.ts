/**
 * The preload of the Mac app's "Confirm it's you" window (DOR-3234).
 *
 * The window's page runs no script; this fills it in and sends what is typed
 * straight to the shell, which talks to the server (`src/main/step-up/`).
 * Nothing is exposed to the page: there is no `contextBridge` here, so even a
 * page that somehow ran script would find no way to the shell.
 */
import { ipcRenderer } from 'electron';

import type {
  StepUpWindowAnswer,
  StepUpWindowSubmit,
  StepUpWindowView,
} from '../shared/step-up-page';

// Mirrors of the `STEP_UP_WINDOW_*_CHANNEL` constants in `shared/step-up-page.ts`.
// Duplicated, not imported, so this preload is one file with no shared chunk,
// which a sandboxed preload could not load (`src/main/step-up/__tests__/step-up-channels.test.ts`
// keeps them equal).
const STEP_UP_WINDOW_VIEW_CHANNEL = 'step-up-window:view';
const STEP_UP_WINDOW_SUBMIT_CHANNEL = 'step-up-window:submit';
const STEP_UP_WINDOW_CLOSE_CHANNEL = 'step-up-window:close';
const STEP_UP_WINDOW_SIGN_IN_CHANNEL = 'step-up-window:sign-in-again';
const STEP_UP_WINDOW_RELOAD_CHANNEL = 'step-up-window:reload';

// Shown only when there is no owner yet, so it is `set`, not `reset`.
const SET_PASSWORD_COMMAND = 'dorkos computer password set';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function end(message: string): void {
  byId('form').hidden = true;
  byId('ended-message').textContent = message;
  byId('ended').hidden = false;
  byId<HTMLButtonElement>('close').focus();
}

function close(): void {
  void ipcRenderer.invoke(STEP_UP_WINDOW_CLOSE_CHANNEL);
}

/** Show the server's words; `textContent` only, so nothing in them is markup. */
function show(view: StepUpWindowView): void {
  byId('reason').textContent = view.reason;
  if (view.requestCode) {
    const row = byId('request-code');
    byId('request-code-text').textContent = `Request ${view.requestCode}`;
    row.setAttribute(
      'aria-label',
      `Request ${view.requestCode
        .split('-')
        .map((group) => group.split('').join(' '))
        .join(', ')}`
    );
    row.hidden = false;
  }
  const notes = byId('notes');
  for (const note of view.notes) {
    const line = document.createElement('p');
    line.className = view.warnings?.includes(note) ? 'warning' : 'muted';
    line.textContent = note;
    notes.append(line);
  }
  if (view.unavailable === 'insecure-connection') {
    end('Confirm this at your computer.');
    return;
  }
  if (view.unavailable === 'extension-risk') {
    end(`${view.blockedLines?.join(' ') ?? ''} Fix it in Settings → Extensions.`.trim());
    return;
  }
  // A mini app's risk cleared after this sign-in began (M1 on #3401, DOR-5086).
  if (view.unavailable === 'stale-sign-in') {
    end('Something changed. Open DorkOS again, then retry.');
    byId('close').className = '';
    byId('sign-in-again').hidden = false;
    byId<HTMLButtonElement>('sign-in-again').focus();
    return;
  }
  // The app window's page is from before a change (DOR-5026, DOR-5086).
  if (view.unavailable === 'stale-page') {
    end('This page opened before a change. Reload it, then try again.');
    byId('close').className = '';
    byId('reload').hidden = false;
    byId<HTMLButtonElement>('reload').focus();
    return;
  }
  if (view.unavailable === 'no-password') {
    end(
      `This computer has no computer password yet. Set one in a terminal: ${SET_PASSWORD_COMMAND}`
    );
    return;
  }
  if (view.confirmLabel) byId('confirm').textContent = view.confirmLabel;
  byId('form').hidden = false;
  byId<HTMLInputElement>('password').focus();
}

let changing = false;
let pending = false;

async function submit(): Promise<void> {
  if (pending) return;
  const status = byId('status');
  const password = byId<HTMLInputElement>('password').value;
  const body: StepUpWindowSubmit = changing
    ? {
        kind: 'change',
        currentPassword: password,
        newPassword: byId<HTMLInputElement>('new-password').value,
      }
    : { kind: 'password', password };
  pending = true;
  byId<HTMLButtonElement>('confirm').disabled = true;
  status.className = '';
  status.textContent = 'Checking…';
  const answer = (await ipcRenderer.invoke(
    STEP_UP_WINDOW_SUBMIT_CHANNEL,
    body
  )) as StepUpWindowAnswer;
  pending = false;
  byId<HTMLButtonElement>('confirm').disabled = false;
  if (answer.kind === 'confirmed') return; // The shell closes the window.
  if (answer.kind === 'ended') {
    end(answer.message);
    return;
  }
  if (answer.kind === 'too-short') {
    changing = true;
    const tooShort = byId('too-short');
    tooShort.textContent = `Your computer password is too short. Choose one of at least ${answer.minLength} characters.`;
    tooShort.hidden = false;
    byId('password-label').textContent = 'Current password';
    byId('new-password-row').hidden = false;
    const next = byId<HTMLInputElement>('new-password');
    next.required = true;
    next.minLength = answer.minLength;
    byId('confirm').textContent = 'Change and confirm';
    status.textContent = '';
    next.focus();
    return;
  }
  status.className = 'error';
  status.textContent = answer.message;
  byId<HTMLInputElement>('password').select();
}

window.addEventListener('DOMContentLoaded', () => {
  byId('form').addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  byId('cancel').addEventListener('click', close);
  byId('close').addEventListener('click', close);
  byId('sign-in-again').addEventListener('click', () => {
    void ipcRenderer.invoke(STEP_UP_WINDOW_SIGN_IN_CHANNEL);
  });
  byId('reload').addEventListener('click', () => {
    void ipcRenderer.invoke(STEP_UP_WINDOW_RELOAD_CHANNEL);
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  void ipcRenderer
    .invoke(STEP_UP_WINDOW_VIEW_CHANNEL)
    .then((view: StepUpWindowView | { ended: string }) => {
      if ('ended' in view) end(view.ended);
      else show(view);
    });
});
