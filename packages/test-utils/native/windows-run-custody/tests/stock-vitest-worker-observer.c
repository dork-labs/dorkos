/* Retain only the participating stock Vitest fixture worker until its native exit. */
#include "../guardian-io.h"
#include "../owner-pipe.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

#if defined(_M_X64)
#define STOCK_ARCH "x64"
#elif defined(_M_ARM64)
#define STOCK_ARCH "arm64"
#elif defined(_M_IX86)
#define STOCK_ARCH "ia32"
#else
#error Unsupported stock Vitest worker observer architecture
#endif

static BOOL positive_number(LPCWSTR text, DWORD *out) {
  if (*text < L'1' || *text > L'9') return FALSE;
  WCHAR *end;
  errno = 0;
  unsigned long parsed = wcstoul(text, &end, 10);
  if (errno != 0 || *end != L'\0') return FALSE;
  *out = parsed;
  return TRUE;
}

static BOOL await_peer(HANDLE pipe, ULONGLONG deadline) {
  OVERLAPPED operation = {0};
  operation.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (operation.hEvent == NULL) return FALSE;
  DWORD transferred = 0;
  BOOL connected = ConnectNamedPipe(pipe, &operation);
  if (!connected) {
    DWORD error = GetLastError();
    if (error == ERROR_PIPE_CONNECTED) connected = TRUE;
    else if (error == ERROR_IO_PENDING)
      connected = dorkos_finish_io(pipe, &operation, &transferred, deadline, NULL);
  }
  CloseHandle(operation.hEvent);
  return connected;
}

int wmain(int argc, WCHAR **argv) {
  DWORD expected_peer;
  DWORD admission_ms;
  if (argc != 4 || !positive_number(argv[2], &expected_peer) ||
      !positive_number(argv[3], &admission_ms) || admission_ms > 15000)
    return 1;

  const ULONGLONG deadline = GetTickCount64() + admission_ms;
  HANDLE pipe = dorkos_create_owner_pipe(argv[1], DORKOS_SCOPE_OWNER);
  if (pipe == INVALID_HANDLE_VALUE) return 1;

  HANDLE worker = NULL;
  const char *stage = "confirm participating worker";
  int result = 1;
  BYTE hello = 0;
  ULONG peer = 0;
  if (!await_peer(pipe, deadline) ||
      !dorkos_pipe_transfer(pipe, &hello, 1, FALSE, deadline, NULL) || hello != 1 ||
      !dorkos_check_owner_pipe_identity(pipe) || !GetNamedPipeClientProcessId(pipe, &peer) ||
      peer != expected_peer || !dorkos_io_is_current(deadline, NULL))
    goto cleanup;

  stage = "retain live worker";
  worker = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, peer);
  if (worker == NULL || GetProcessId(worker) != peer ||
      WaitForSingleObject(worker, 0) != WAIT_TIMEOUT)
    goto cleanup;
  if (printf("held %lu " STOCK_ARCH "\n", (unsigned long)peer) < 0 || fflush(stdout) != 0)
    goto cleanup;

  stage = "acknowledge live worker";
  BYTE ready = 2;
  if (!dorkos_pipe_transfer(pipe, &ready, 1, TRUE, deadline, NULL)) goto cleanup;

  stage = "observe exact worker terminal state";
  DWORD exit_code;
  /* The driver still enforces the original twelve-second hold and eight-second join. */
  if (WaitForSingleObject(worker, 20000) != WAIT_OBJECT_0 ||
      !GetExitCodeProcess(worker, &exit_code))
    goto cleanup;
  if (printf("terminal %lu %lu\n", (unsigned long)peer, (unsigned long)exit_code) < 0 ||
      fflush(stdout) != 0)
    goto cleanup;
  result = 0;

cleanup:
  if (worker != NULL) CloseHandle(worker);
  CloseHandle(pipe);
  if (result != 0) fprintf(stderr, "Stock Vitest worker observer could not %s.\n", stage);
  return result;
}
