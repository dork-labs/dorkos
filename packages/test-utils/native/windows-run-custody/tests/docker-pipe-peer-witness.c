#include "../docker-pipe-peer.h"
#include "../guardian-io.h"
#include "../owner-attempt.h"
#include "../owner-pipe.h"
#include "../suspended-target.h"

#include <aclapi.h>
#include <io.h>
#include <stdio.h>
#include <string.h>
#include <strsafe.h>
#include <wchar.h>

#define FIXTURE_MS 10000

/* Fixed, harmless frames through the real HTTP parser on the parent's private stdio lane. */
static BYTE ping[] = "HEAD /_ping HTTP/1.1\r\nHost: docker\r\nConnection: close\r\n\r\n";
static const BYTE pong[] = "HTTP/1.1 200 OK\r\nAPI-Version: 1.52\r\nConnection: close\r\n\r\n";

static BOOL exchange_ping(HANDLE pipe, ULONGLONG deadline) {
  BYTE reply[sizeof(pong) - 1];
  return dorkos_pipe_transfer(pipe, ping, sizeof(ping) - 1, TRUE, deadline, NULL) &&
         dorkos_pipe_transfer(pipe, reply, sizeof(reply), FALSE, deadline, NULL) &&
         memcmp(reply, pong, sizeof(reply)) == 0;
}

static BOOL relay_ping(HANDLE pipe, HANDLE peer, ULONGLONG deadline) {
  HANDLE lane = (HANDLE)_get_osfhandle(3);
  BYTE request[sizeof(ping) - 1];
  BYTE reply[sizeof(pong) - 1];
  return GetFileType(lane) == FILE_TYPE_PIPE && dorkos_is_docker_pipe_peer(pipe, peer) &&
         dorkos_pipe_transfer(pipe, request, sizeof(request), FALSE, deadline, peer) &&
         dorkos_pipe_transfer(lane, request, sizeof(request), TRUE, deadline, peer) &&
         dorkos_pipe_transfer(lane, reply, sizeof(reply), FALSE, deadline, peer) &&
         dorkos_pipe_transfer(pipe, reply, sizeof(reply), TRUE, deadline, peer);
}

/* Each client has its own bounded read, even if the parent disappears. */
static int client(LPCWSTR scope, LPCWSTR role) {
  WCHAR name[96];
  if ((wcscmp(role, L"scope") != 0 && wcscmp(role, L"main") != 0) ||
      FAILED(StringCchPrintfW(name, ARRAYSIZE(name), L"\\\\.\\pipe\\dorkos-run-custody-%ls-%ls",
                              scope, role)))
    return 2;
  HANDLE pipe = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                            FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS,
                            NULL);
  if (pipe == INVALID_HANDLE_VALUE) return 3;
  BYTE marker = 0;
  ULONGLONG deadline = GetTickCount64() + FIXTURE_MS;
  BOOL read = dorkos_pipe_transfer(pipe, &marker, 1, FALSE, deadline, NULL) &&
              (marker == 1 || (marker == 2 && exchange_ping(pipe, deadline)));
  CloseHandle(pipe);
  return read ? 0 : 4;
}

/* Match the existing native launcher's creation-time Job and retained handle. */
static BOOL start_client(LPCWSTR scope, LPCWSTR role, DorkosSuspendedTarget *target) {
  WCHAR self[MAX_PATH];
  WCHAR cwd[MAX_PATH];
  WCHAR args[96];
  WCHAR environment[] = L"DORKOS_DOCKER_PIPE_WITNESS=1\0";
  DWORD length = GetModuleFileNameW(NULL, self, ARRAYSIZE(self));
  DWORD directory = GetCurrentDirectoryW(ARRAYSIZE(cwd), cwd);
  if (length == 0 || length >= ARRAYSIZE(self) || directory == 0 || directory >= ARRAYSIZE(cwd) ||
      FAILED(StringCchPrintfW(args, ARRAYSIZE(args), L"fixture %ls %ls", scope, role)))
    return FALSE;
  HANDLE discard = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE,
                               FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
  if (discard == INVALID_HANDLE_VALUE) return FALSE;
  DorkosTargetStdio stdio_handles = {discard, discard, discard};
  BOOL created = dorkos_create_suspended_target(self, args, cwd, environment, &stdio_handles, target);
  CloseHandle(discard);
  BOOL member = FALSE;
  return created && IsProcessInJob(target->process.hProcess, target->job, &member) && member &&
         ResumeThread(target->process.hThread) == 1;
}

static BOOL exited(HANDLE process, DWORD expected) {
  DWORD code = 0;
  return WaitForSingleObject(process, FIXTURE_MS) == WAIT_OBJECT_0 &&
         GetExitCodeProcess(process, &code) && code == expected;
}

/* Inspect the object Windows created independently of the constructor. */
static BOOL private_pipe(HANDLE pipe) {
  DWORD flags = 0;
  HANDLE token = NULL;
  if (!GetHandleInformation(pipe, &flags) || (flags & HANDLE_FLAG_INHERIT) != 0 ||
      !OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token))
    return FALSE;

  union { TOKEN_USER value; BYTE bytes[512]; } user;
  union { TOKEN_GROUPS value; BYTE bytes[512]; } logon;
  DWORD size = 0;
  PSID owner = NULL;
  PACL acl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  void *entry = NULL;
  BOOL matched = FALSE;
  if (GetTokenInformation(token, TokenUser, &user, sizeof(user), &size) &&
      GetTokenInformation(token, TokenLogonSid, &logon, sizeof(logon), &size) &&
      logon.value.GroupCount == 1 &&
      GetSecurityInfo(pipe, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                      &owner, NULL, &acl, NULL, &descriptor) == ERROR_SUCCESS &&
      owner != NULL && EqualSid(owner, user.value.User.Sid) &&
      acl != NULL && acl->AceCount == 1 && GetAce(acl, 0, &entry)) {
    ACCESS_ALLOWED_ACE *ace = entry;
    matched = ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE &&
              ace->Mask == (FILE_GENERIC_READ | FILE_GENERIC_WRITE) &&
              EqualSid(&ace->SidStart, logon.value.Groups[0].Sid);
  }
  if (descriptor != NULL) LocalFree(descriptor);
  CloseHandle(token);
  return matched;
}

static int witness(LPCWSTR scope, BOOL cancel, BOOL bridge) {
  HANDLE pipes[2] = {INVALID_HANDLE_VALUE, INVALID_HANDLE_VALUE};
  DorkosSuspendedTarget children[2] = {0};
  ULONGLONG deadline = GetTickCount64() + FIXTURE_MS;
  const char *phase = "create";
  for (size_t i = 0; i < 2; ++i) {
    DorkosOwnerRole role = i == 0 ? DORKOS_SCOPE_OWNER : DORKOS_MAIN_OWNER;
    pipes[i] = dorkos_create_owner_pipe(scope, role);
    if (pipes[i] == INVALID_HANDLE_VALUE || !private_pipe(pipes[i])) goto finish;
    HANDLE duplicate = dorkos_create_owner_pipe(scope, role);
    if (duplicate != INVALID_HANDLE_VALUE) {
      CloseHandle(duplicate);
      goto finish;
    }
  }
  phase = "connect";
  for (size_t i = 0; i < 2; ++i) {
    if (!start_client(scope, i == 0 ? L"scope" : L"main", &children[i]) ||
        !dorkos_connect_owner_attempt_pipe(pipes[i], deadline, children[i].process.hProcess))
      goto finish;
  }
  phase = "identify";
  for (size_t i = 0; i < 2; ++i) {
    if (!dorkos_is_docker_pipe_peer(pipes[i], children[i].process.hProcess) ||
        dorkos_is_docker_pipe_peer(pipes[i], children[1 - i].process.hProcess))
      goto finish;
  }
  phase = "retire";
  for (size_t i = 0; i < 2; ++i) {
    HANDLE peer = children[i].process.hProcess;
    if (!dorkos_is_docker_pipe_peer(pipes[i], peer)) goto finish;
    if (cancel && i == 0) {
      if (!TerminateJobObject(children[i].job, ERROR_CANCELLED) || !exited(peer, ERROR_CANCELLED))
        goto finish;
    } else {
      BYTE marker = (BYTE)(bridge && i == 0 ? 2 : 1);
      if (!dorkos_pipe_transfer(pipes[i], &marker, 1, TRUE, deadline, NULL)) goto finish;
      if (marker == 2 && !relay_ping(pipes[i], peer, deadline)) {
        phase = "private-http";
        goto finish;
      }
      if (!exited(peer, 0)) goto finish;
    }
    if (dorkos_is_docker_pipe_peer(pipes[i], peer)) goto finish;
  }
  phase = NULL;

finish:
  for (size_t i = 0; i < 2; ++i) {
    if (pipes[i] != INVALID_HANDLE_VALUE) CloseHandle(pipes[i]);
    if (children[i].job != NULL) {
      if (!CloseHandle(children[i].job)) phase = "close-job";
      if (WaitForSingleObject(children[i].process.hProcess, FIXTURE_MS) != WAIT_OBJECT_0)
        phase = "join";
      CloseHandle(children[i].process.hThread);
      CloseHandle(children[i].process.hProcess);
    }
  }
  if (phase != NULL) {
    fprintf(stderr, "Private pipe witness failed during %s\n", phase);
    return 1;
  }
  if (bridge) return puts("private-http-completed") == EOF ? 1 : 0;
  return puts(cancel ? "selected-cancelled-control-completed" : "exact-peer-only") == EOF ? 1 : 0;
}

/* Use only the hosted image's installed CLI. Never search PATH or inherit Docker
 * settings. The private pipe and Job already exist when this child starts. */
static BOOL start_docker(LPCWSTR scope, LPCWSTR file, DorkosSuspendedTarget *target) {
  WCHAR exe[MAX_PATH], root[MAX_PATH], cwd[MAX_PATH], args[256];
  WCHAR env[4 * MAX_PATH + 64] = {0};
  UINT bin = GetSystemDirectoryW(exe, ARRAYSIZE(exe));
  UINT system = GetWindowsDirectoryW(root, ARRAYSIZE(root));
  DWORD directory = GetCurrentDirectoryW(ARRAYSIZE(cwd), cwd);
  if (!bin || bin >= ARRAYSIZE(exe) || !system || system >= ARRAYSIZE(root) ||
      !directory || directory >= ARRAYSIZE(cwd) ||
      FAILED(StringCchCatW(exe, ARRAYSIZE(exe), L"\\docker.exe")) ||
      _wcsicmp(exe, file) != 0 || !CreateDirectoryW(L"config", NULL) ||
      FAILED(StringCchPrintfW(args, ARRAYSIZE(args),
          L"docker --config config --host npipe:////./pipe/dorkos-run-custody-%ls-scope "
          L"version --format {{.Server.Version}}", scope)))
    return FALSE;
  LPCWSTR names[] = {L"SystemRoot", L"TEMP", L"TMP", L"USERPROFILE"};
  size_t offset = 0;
  for (size_t i = 0; i < ARRAYSIZE(names); ++i) {
    if (FAILED(StringCchPrintfW(env + offset, ARRAYSIZE(env) - offset - 1, L"%ls=%ls",
                                names[i], i == 0 ? root : cwd)))
      return FALSE;
    offset += wcslen(env + offset) + 1;
  }
  DorkosTargetStdio stream = {GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE),
                             GetStdHandle(STD_ERROR_HANDLE)};
  BOOL member = FALSE;
  return dorkos_create_suspended_target(file, args, cwd, env, &stream, target) &&
         IsProcessInJob(target->process.hProcess, target->job, &member) && member &&
         ResumeThread(target->process.hThread) == 1;
}

/* The two requests have no body. Forward the original header blocks verbatim
 * to Node. Only the version reply has a body, one length-delimited JSON line. */
static BOOL relay_block(HANDLE from, HANDLE to, HANDLE peer, ULONGLONG deadline,
                        BOOL body, BOOL *disconnected) {
  BYTE block[4096];
  for (DWORD n = 1; n <= sizeof(block); ++n) {
    if (!dorkos_pipe_transfer(from, &block[n - 1], 1, FALSE, deadline, peer)) {
      DWORD error = GetLastError();
      if (disconnected != NULL && n == 1)
        *disconnected = error == ERROR_BROKEN_PIPE || error == ERROR_NO_DATA;
      return FALSE;
    }
    if (body ? block[n - 1] == '\n' : (n >= 4 && memcmp(block + n - 4, "\r\n\r\n", 4) == 0))
      return dorkos_pipe_transfer(to, block, n, TRUE, deadline, peer);
  }
  return FALSE;
}

static int docker_version(LPCWSTR scope, LPCWSTR file) {
  DorkosSuspendedTarget child = {0};
  ULONGLONG deadline = GetTickCount64() + FIXTURE_MS;
  HANDLE pipe = dorkos_create_owner_pipe(scope, DORKOS_SCOPE_OWNER);
  HANDLE lane = (HANDLE)_get_osfhandle(3);
  HANDLE peer = NULL;
  BOOL reconnected = FALSE;
  const char *phase = "launch";
  if (pipe == INVALID_HANDLE_VALUE || !private_pipe(pipe) ||
      GetFileType(lane) != FILE_TYPE_PIPE || !start_docker(scope, file, &child))
    goto finish;
  peer = child.process.hProcess;
  phase = "ping";
  if (!dorkos_connect_owner_attempt_pipe(pipe, deadline, peer) ||
      !dorkos_is_docker_pipe_peer(pipe, peer) ||
      !relay_block(pipe, lane, peer, deadline, FALSE, NULL) ||
      !relay_block(lane, pipe, peer, deadline, FALSE, NULL))
    goto finish;
  phase = "version";
  if (!relay_block(pipe, lane, peer, deadline, FALSE, &reconnected)) {
    /* A different connection gets a fresh parser and a new kernel peer check.
     * Never retry after any partial request or an ambiguous write. */
    lane = (HANDLE)_get_osfhandle(4);
    if (!reconnected || GetFileType(lane) != FILE_TYPE_PIPE || !DisconnectNamedPipe(pipe) ||
        !dorkos_connect_owner_attempt_pipe(pipe, deadline, peer) ||
        !dorkos_is_docker_pipe_peer(pipe, peer) ||
        !relay_block(pipe, lane, peer, deadline, FALSE, NULL))
      goto finish;
  }
  if (!dorkos_is_docker_pipe_peer(pipe, peer) ||
      !relay_block(lane, pipe, peer, deadline, FALSE, NULL) ||
      !relay_block(lane, pipe, peer, deadline, TRUE, NULL))
    goto finish;
  phase = "exit";
  if (!exited(peer, 0) || dorkos_is_docker_pipe_peer(pipe, peer)) goto finish;
  phase = NULL;
finish:
  if (pipe != INVALID_HANDLE_VALUE) CloseHandle(pipe);
  if (child.job != NULL) {
    if (!CloseHandle(child.job)) phase = "close-job";
    if (WaitForSingleObject(child.process.hProcess, FIXTURE_MS) != WAIT_OBJECT_0) phase = "join";
    CloseHandle(child.process.hThread);
    CloseHandle(child.process.hProcess);
  }
  if (phase != NULL) {
    fprintf(stderr, "Private version witness failed during %s\n", phase);
    return 1;
  }
  return puts(reconnected ? "reconnected" : "reused") == EOF ? 1 : 0;
}

int wmain(int argc, WCHAR **argv) {
  if ((argc != 2 && argc != 3 && argc != 4) || wcslen(argv[1]) != 32 ||
      wcsspn(argv[1], L"0123456789abcdef") != 32)
    return 2;
  if (argc == 4) return wcscmp(argv[2], L"--version") == 0 ? docker_version(argv[1], argv[3]) : 2;
  if (argc == 2) return witness(argv[1], FALSE, FALSE);
  if (wcscmp(argv[2], L"--cancel") == 0) return witness(argv[1], TRUE, FALSE);
  if (wcscmp(argv[2], L"--http") == 0) return witness(argv[1], FALSE, TRUE);
  return client(argv[1], argv[2]);
}
