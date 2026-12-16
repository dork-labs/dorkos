/* Synthetic Docker-shaped tool: one local guardian pipe and no registry/network. */
#include "../guardian-io.h"
#include <stdio.h>
#include <strsafe.h>
#include <string.h>
#include <wchar.h>

#define BODY "{\"status\":\"fixture-complete\"}"
int wmain(int argc, WCHAR **argv) {
  const WCHAR prefix[] = L"--host=npipe:////./pipe/dorkos-eval-";
  if (argc != 7 || wcsncmp(argv[1], prefix, ARRAYSIZE(prefix) - 1) != 0 ||
      wcslen(argv[1]) != ARRAYSIZE(prefix) - 1 + 32 ||
      wcsspn(argv[1] + ARRAYSIZE(prefix) - 1, L"0123456789abcdef") != 32 ||
      wcscmp(argv[2], L"image") || wcscmp(argv[3], L"pull") ||
      wcscmp(argv[4], L"--quiet") || wcscmp(argv[5], L"--") ||
      (wcscmp(argv[6], L"fixture-local:complete") && wcscmp(argv[6], L"fixture-local:hold"))) return 2;
  WCHAR pipe_name[96];
  if (FAILED(StringCchPrintfW(pipe_name, ARRAYSIZE(pipe_name), L"\\\\.\\pipe\\dorkos-eval-%ls",
                              argv[1] + ARRAYSIZE(prefix) - 1))) return 2;
  HANDLE pipe = CreateFileW(pipe_name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
      FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS, NULL);
  if (pipe == INVALID_HANDLE_VALUE) return 3;
  BYTE request[] = "POST /v1.52/images/create?fromImage=fixture-local&tag=stable HTTP/1.1\r\n"
                   "Host: api.moby.localhost\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  ULONGLONG deadline = GetTickCount64() + 10000;
  BOOL valid = dorkos_pipe_transfer(pipe, request, sizeof(request) - 1, TRUE, deadline, NULL);
  char response[2048] = {0};
  size_t used = 0;
  while (valid && used + 1 < sizeof(response)) {
    valid = dorkos_pipe_transfer(pipe, (BYTE *)&response[used], 1, FALSE, deadline, NULL);
    if (!valid) break;
    response[++used] = '\0';
    char *body = strstr(response, "\r\n\r\n");
    if (body == NULL || strlen(body + 4) < sizeof(BODY) - 1) continue;
    valid = strncmp(response, "HTTP/1.1 200 OK\r\n", 17) == 0 &&
            strstr(response, "Content-Length: 29\r\n") != NULL &&
            strcmp(body + 4, BODY) == 0;
    break;
  }
  BOOL hold = wcscmp(argv[6], L"fixture-local:hold") == 0;
  if (!hold && !CloseHandle(pipe)) valid = FALSE;
  if (!valid || strstr(response, "\r\n\r\n" BODY) == NULL) {
    if (hold) CloseHandle(pipe);
    return 4;
  }
  if (puts(hold ? "bridge-response-held" : "bridge-response-complete") == EOF || fflush(stdout) != 0) return 5;
  // Keep the private client handle open: the guardian's request worker is
  // genuinely blocked in ReadFile until owner loss cancels and joins it.
  if (hold) { Sleep(30000); if (!CloseHandle(pipe)) return 6; }
  return 0;
}
