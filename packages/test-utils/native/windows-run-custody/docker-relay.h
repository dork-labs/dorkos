#ifndef DORKOS_WINDOWS_RUN_CUSTODY_DOCKER_RELAY_H
#define DORKOS_WINDOWS_RUN_CUSTODY_DOCKER_RELAY_H
#include <windows.h>

typedef struct {
  HANDLE pipe;
  HANDLE wire;
  HANDLE target; /* Borrowed until both workers are joined. */
  HANDLE cancel;
  HANDLE failed;
  HANDLE workers[2];
} DorkosDockerRelay;

BOOL dorkos_prepare_docker_relay(DorkosDockerRelay *relay, LPCWSTR scope, HANDLE wire);
DWORD dorkos_start_docker_relay(DorkosDockerRelay *relay, HANDLE target);
/* On a join timeout exits the guardian rather than release a borrowed live-I/O handle. */
DWORD dorkos_join_docker_relay(DorkosDockerRelay *relay, ULONGLONG deadline);
DWORD dorkos_close_docker_relay(DorkosDockerRelay *relay);
#endif
