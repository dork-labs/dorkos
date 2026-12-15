/**
 * The preload of the "Updating your data" window.
 *
 * The page runs no script; this fills it in from what the shell sends and
 * wires its three buttons straight to the shell (`src/main/data-update/`).
 * Nothing is exposed to the page: there is no `contextBridge` here, so even a
 * page that somehow ran script would find no way to the shell.
 */
import { ipcRenderer } from 'electron';

import {
  DATA_UPDATE_COPY_DETAILS_CHANNEL,
  DATA_UPDATE_GET_VIEW_CHANNEL,
  DATA_UPDATE_QUIT_CHANNEL,
  DATA_UPDATE_TRY_AGAIN_CHANNEL,
  DATA_UPDATE_VIEW_CHANNEL,
  type DataUpdateView,
} from '../shared/data-update-page';
import { applyDataUpdatePage, describeDataUpdateView } from './data-update-view';

/** How long "Copy details" reads "Copied". */
const COPIED_MS = 2_000;

let view: DataUpdateView | null = null;

function render(): void {
  if (view) applyDataUpdatePage(document, describeDataUpdateView(view, Date.now()));
}

function show(next: DataUpdateView | null): void {
  if (!next) return;
  const becameFailed = next.state === 'failed' && view?.state !== 'failed';
  view = next;
  render();
  if (becameFailed) document.getElementById('try-again')?.focus();
}

window.addEventListener('DOMContentLoaded', () => {
  const copy = document.getElementById('copy-details')!;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  document.getElementById('try-again')!.addEventListener('click', () => {
    void ipcRenderer.invoke(DATA_UPDATE_TRY_AGAIN_CHANNEL);
  });
  copy.addEventListener('click', () => {
    void ipcRenderer.invoke(DATA_UPDATE_COPY_DETAILS_CHANNEL).then(() => {
      copy.textContent = 'Copied';
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copy.textContent = 'Copy details'), COPIED_MS);
    });
  });
  document.getElementById('quit')!.addEventListener('click', () => {
    void ipcRenderer.invoke(DATA_UPDATE_QUIT_CHANNEL);
  });

  ipcRenderer.on(DATA_UPDATE_VIEW_CHANNEL, (_event, next: DataUpdateView) => show(next));
  void ipcRenderer.invoke(DATA_UPDATE_GET_VIEW_CHANNEL).then(show);
  // The elapsed time ticks every second; only what changed is written.
  setInterval(render, 1_000);
});
