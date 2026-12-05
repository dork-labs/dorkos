#include "docker-relay.h"
#include "guardian-io.h"
#include "owner-pipe.h"
#include "relay-copy.h"

static BOOL closed_pipe(DWORD error) {
  return error == ERROR_BROKEN_PIPE || error == ERROR_PIPE_NOT_CONNECTED || error == ERROR_NO_DATA;
}

typedef struct {
  DorkosDockerRelay *relay;
  HANDLE source;
  HANDLE destination;
  HANDLE event;
  DWORD error;
} Copy;

static int current(void *context) {
  Copy *copy = context;
  return WaitForSingleObject(copy->relay->cancel, 0) == WAIT_TIMEOUT;
}

static int read_chunk(void *context, uint8_t *bytes, uint32_t capacity, uint32_t *count) {
  Copy *copy = context;
  OVERLAPPED operation = {0};
  operation.hEvent = copy->event;
  DWORD received = 0;
  if (!ResetEvent(copy->event)) { copy->error = GetLastError(); return DORKOS_RELAY_FAILED; }
  BOOL read = ReadFile(copy->source, bytes, capacity, NULL, &operation);
  if (read) read = GetOverlappedResult(copy->source, &operation, &received, FALSE);
  else if (GetLastError() == ERROR_IO_PENDING)
    read = dorkos_finish_io(copy->source, &operation, &received, (ULONGLONG)-1, copy->relay->cancel);
  if (!read) {
    copy->error = GetLastError();
    if (!current(copy)) return DORKOS_RELAY_CANCELLED;
    return closed_pipe(copy->error) ? DORKOS_RELAY_EOF : DORKOS_RELAY_FAILED;
  }
  *count = received;
  return received == 0 ? DORKOS_RELAY_EOF : DORKOS_RELAY_DATA;
}

static int write_chunk(void *context, const uint8_t *bytes, uint32_t length, uint32_t *count) {
  Copy *copy = context;
  if (!dorkos_pipe_transfer(copy->destination, (BYTE *)bytes, length, TRUE,
                            (ULONGLONG)-1, copy->relay->cancel)) {
    copy->error = GetLastError();
    return current(copy) ? DORKOS_RELAY_FAILED : DORKOS_RELAY_CANCELLED;
  }
  *count = length;
  return DORKOS_RELAY_DATA;
}

static DWORD pump(DorkosDockerRelay *relay, HANDLE source, HANDLE destination) {
  Copy copy = {relay, source, destination, CreateEventW(NULL, TRUE, FALSE, NULL), ERROR_SUCCESS};
  if (copy.event == NULL) { DWORD error = GetLastError(); SetEvent(relay->failed); return error; }
  DorkosRelayCopy io = {&copy, current, read_chunk, write_chunk};
  int result = dorkos_copy_relay(&io);
  DWORD error = result == DORKOS_RELAY_FAILED
    ? (copy.error == ERROR_SUCCESS ? ERROR_INVALID_DATA : copy.error) : ERROR_SUCCESS;
  if (!CloseHandle(copy.event) && error == ERROR_SUCCESS) error = GetLastError();
  if (error != ERROR_SUCCESS) SetEvent(relay->failed);
  return error;
}

static DWORD WINAPI response_worker(void *context) {
  DorkosDockerRelay *relay = context;
  return pump(relay, relay->wire, relay->pipe);
}

static DWORD WINAPI request_worker(void *context) {
  DorkosDockerRelay *relay = context;
  OVERLAPPED connection = {0};
  connection.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (connection.hEvent == NULL) { DWORD error = GetLastError(); SetEvent(relay->failed); return error; }
  DWORD error = ERROR_SUCCESS;
  BOOL connected = ConnectNamedPipe(relay->pipe, &connection);
  if (!connected) {
    error = GetLastError();
    if (error == ERROR_PIPE_CONNECTED) connected = TRUE;
    else if (error == ERROR_IO_PENDING) {
      DWORD ignored;
      connected = dorkos_finish_io(relay->pipe, &connection, &ignored,
                                    (ULONGLONG)-1, relay->cancel);
      error = connected ? ERROR_SUCCESS : GetLastError();
    }
  }
  if (!CloseHandle(connection.hEvent) && connected) { connected = FALSE; error = GetLastError(); }
  if (!connected) {
    if (WaitForSingleObject(relay->cancel, 0) != WAIT_OBJECT_0) SetEvent(relay->failed);
    return error;
  }
  ULONG peer = 0;
  if (!dorkos_io_is_current((ULONGLONG)-1, relay->cancel)) return ERROR_CANCELLED;
  if (!GetNamedPipeClientProcessId(relay->pipe, &peer) ||
      peer != GetProcessId(relay->target) || peer == 0 ||
      WaitForSingleObject(relay->target, 0) != WAIT_TIMEOUT) {
    SetEvent(relay->failed);
    return ERROR_ACCESS_DENIED;
  }
  relay->workers[1] = CreateThread(NULL, 0, response_worker, relay, 0, NULL);
  if (relay->workers[1] == NULL) { DWORD error = GetLastError(); SetEvent(relay->failed); return error; }
  return pump(relay, relay->pipe, relay->wire);
}

BOOL dorkos_prepare_docker_relay(DorkosDockerRelay *relay, LPCWSTR scope, HANDLE wire) {
  ZeroMemory(relay, sizeof(*relay));
  relay->pipe = INVALID_HANDLE_VALUE;
  relay->wire = wire;
  relay->cancel = CreateEventW(NULL, TRUE, FALSE, NULL);
  relay->failed = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (relay->cancel == NULL || relay->failed == NULL) return FALSE;
  relay->pipe = dorkos_create_docker_pipe(scope);
  return relay->pipe != INVALID_HANDLE_VALUE;
}

DWORD dorkos_start_docker_relay(DorkosDockerRelay *relay, HANDLE target) {
  relay->target = target;
  relay->workers[0] = CreateThread(NULL, 0, request_worker, relay, 0, NULL);
  return relay->workers[0] == NULL ? GetLastError() : ERROR_SUCCESS;
}

DWORD dorkos_join_docker_relay(DorkosDockerRelay *relay, ULONGLONG deadline) {
  DWORD error = ERROR_SUCCESS;
  if (relay->cancel == NULL) return ERROR_SUCCESS;
  if (!SetEvent(relay->cancel)) error = GetLastError();
  if (relay->pipe != INVALID_HANDLE_VALUE && !CancelIoEx(relay->pipe, NULL) &&
      GetLastError() != ERROR_NOT_FOUND && error == ERROR_SUCCESS) error = GetLastError();
  if (relay->wire != NULL && relay->wire != INVALID_HANDLE_VALUE &&
      !CancelIoEx(relay->wire, NULL) && GetLastError() != ERROR_NOT_FOUND &&
      error == ERROR_SUCCESS) error = GetLastError();
  /* Join request first: it is the only writer of the response-worker handle. */
  for (size_t i = 0; i < ARRAYSIZE(relay->workers); ++i) {
    HANDLE worker = relay->workers[i];
    if (worker == NULL) continue;
    ULONGLONG now = GetTickCount64();
    DWORD wait = WaitForSingleObject(worker, now < deadline ? (DWORD)(deadline - now) : 0);
    if (wait != WAIT_OBJECT_0) ExitProcess(ERROR_OPERATION_ABORTED);
    DWORD outcome;
    if (!GetExitCodeThread(worker, &outcome)) error = GetLastError();
    else if (outcome != ERROR_SUCCESS && outcome != ERROR_CANCELLED &&
             outcome != ERROR_OPERATION_ABORTED && error == ERROR_SUCCESS) error = outcome;
  }
  return error;
}

DWORD dorkos_close_docker_relay(DorkosDockerRelay *relay) {
  DWORD error = ERROR_SUCCESS;
  for (size_t i = 0; i < ARRAYSIZE(relay->workers); ++i)
    if (relay->workers[i] != NULL && !CloseHandle(relay->workers[i]) && error == ERROR_SUCCESS)
      error = GetLastError();
  if (relay->pipe != INVALID_HANDLE_VALUE && !CloseHandle(relay->pipe) && error == ERROR_SUCCESS)
    error = GetLastError();
  if (relay->cancel != NULL && !CloseHandle(relay->cancel) && error == ERROR_SUCCESS)
    error = GetLastError();
  if (relay->failed != NULL && !CloseHandle(relay->failed) && error == ERROR_SUCCESS)
    error = GetLastError();
  return error;
}
