/* Inert console fixture for the ordinary OpenCode project smoke entry. */
#include <windows.h>

#include <stdio.h>
#include <wchar.h>

int wmain(int argc, WCHAR **argv) {
  if (argc != 5 || wcscmp(argv[1], L"run") != 0 ||
      wcscmp(argv[2], L"--model") != 0 ||
      wcscmp(argv[3], L"offline/windows-smoke-fixture") != 0 || argv[4][0] == L'\0')
    return 2;

  WCHAR path[4096];
  DWORD capacity = (DWORD)(sizeof(path) / sizeof(path[0]));
  DWORD length = GetModuleFileNameW(NULL, path, capacity);
  if (length == 0 || length >= capacity) return 3;
  WCHAR *basename = wcsrchr(path, L'\\');
  if (basename == NULL) return 3;
  ++basename;
  const WCHAR marker[] = L"fixture-started";
  size_t marker_length = sizeof(marker) / sizeof(marker[0]);
  if ((size_t)(basename - path) + marker_length > capacity) return 3;
  wmemcpy(basename, marker, marker_length);
  HANDLE file = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
  if (file == INVALID_HANDLE_VALUE) return 4;
  const char evidence[] = "ordinary-smoke-fixture\n";
  DWORD written = 0;
  DWORD size = (DWORD)(sizeof(evidence) - 1);
  BOOL succeeded = WriteFile(file, evidence, size, &written, NULL);
  if (!CloseHandle(file) || !succeeded || written != size) return 4;

  if (fputs("dorkos-harness-smoke-sentinel-7f3a91\n", stdout) < 0 ||
      fputs("ordinary Windows smoke fixture diagnostic\n", stderr) < 0)
    return 5;
  return 23;
}
