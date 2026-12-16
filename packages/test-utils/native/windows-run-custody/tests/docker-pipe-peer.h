#ifndef DORKOS_WINDOWS_RUN_CUSTODY_DOCKER_PIPE_PEER_H
#define DORKOS_WINDOWS_RUN_CUSTODY_DOCKER_PIPE_PEER_H

#include <windows.h>

/*
 * Only for a connected owner-private local pipe on a fresh, dedicated scope.
 * Borrow the handle returned by CreateProcessW for the selected CLI throughout
 * the connection. Docker's pipe client uses anonymous SQOS. Check its kernel
 * process identity before forwarding any bytes and again on every reconnect.
 * This check grants no access to the guardian's owner protocol.
 */
static inline BOOL dorkos_is_docker_pipe_peer(HANDLE pipe, HANDLE child) {
  if (child == NULL || child == INVALID_HANDLE_VALUE) return FALSE;
  ULONG peer = 0;
  DWORD expected = GetProcessId(child);
  return expected != 0 && GetNamedPipeClientProcessId(pipe, &peer) &&
         peer == expected && WaitForSingleObject(child, 0) == WAIT_TIMEOUT;
}

#endif
