/* Handle-relative metadata I/O for the test broker's owned inbox only. */
#include "private-record.h"

#include <stddef.h>
#include <string.h>
#include <wchar.h>
#include <winternl.h>
#include "private-directory.h"

/* The user-mode SDK omits these native file information classes and declaration. */
#define RENAME_INFORMATION ((FILE_INFORMATION_CLASS)10)
#define RENAME_INFORMATION_EX ((FILE_INFORMATION_CLASS)65)

NTSYSAPI NTSTATUS NTAPI NtSetInformationFile(HANDLE file, PIO_STATUS_BLOCK result,
                                            PVOID information, ULONG length,
                                            FILE_INFORMATION_CLASS information_class);

/* FILE_RENAME_INFORMATION flags documented for FileRenameInformationEx. */
#define RENAME_REPLACE_EXISTING 0x00000001
#define RENAME_ALLOW_OPEN_TARGET 0x00000002

static DWORD open_record(HANDLE directory, WCHAR *name, ACCESS_MASK access,
                         ULONG sharing, ULONG disposition, HANDLE *record) {
  const USHORT length = (USHORT)(wcslen(name) * sizeof(WCHAR));
  UNICODE_STRING leaf = {length, (USHORT)(length + sizeof(WCHAR)), name};
  OBJECT_ATTRIBUTES attributes = {sizeof(attributes), directory, &leaf, OBJ_CASE_INSENSITIVE,
                                  NULL, NULL};
  IO_STATUS_BLOCK result;
  *record = INVALID_HANDLE_VALUE;
  const NTSTATUS status = NtCreateFile(record, access | FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE,
                                       &attributes, &result, NULL, FILE_ATTRIBUTE_NORMAL,
                                       sharing, disposition,
                                       FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT |
                                           FILE_SYNCHRONOUS_IO_NONALERT,
                                       NULL, 0);
  if (status < 0) {
    *record = INVALID_HANDLE_VALUE;
    return RtlNtStatusToDosError(status);
  }
  return ERROR_SUCCESS;
}

static BOOL missing(DWORD error) {
  return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND;
}

static DWORD close_record(HANDLE record, DWORD error) {
  if (!CloseHandle(record) && error == ERROR_SUCCESS) return GetLastError();
  return error;
}

static DWORD delete_record(HANDLE record) {
  const FILE_DISPOSITION_INFO disposition = {TRUE};
  return SetFileInformationByHandle(record, FileDispositionInfo, (void *)&disposition,
                                    sizeof(disposition))
             ? ERROR_SUCCESS : GetLastError();
}

static DWORD verify_record(HANDLE record, DWORD *length) {
  FILE_ATTRIBUTE_TAG_INFO attributes;
  FILE_STANDARD_INFO standard;
  if (!GetFileInformationByHandleEx(record, FileAttributeTagInfo, &attributes, sizeof(attributes)) ||
      !GetFileInformationByHandleEx(record, FileStandardInfo, &standard, sizeof(standard)))
    return GetLastError();
  if (GetFileType(record) != FILE_TYPE_DISK ||
      (attributes.FileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
      standard.Directory || standard.DeletePending || standard.NumberOfLinks != 1 ||
      standard.EndOfFile.QuadPart < 0 || standard.EndOfFile.QuadPart > DORKOS_RECORD_LIMIT)
    return ERROR_INVALID_DATA;
  *length = (DWORD)standard.EndOfFile.QuadPart;
  return dorkos_verify_inbox_record_acl(record);
}

static DWORD read_record(HANDLE record, BYTE *bytes, DWORD *length) {
  DWORD size = 0, count = 0;
  *length = 0;
  DWORD error = verify_record(record, &size);
  if (error != ERROR_SUCCESS) return error;
  if (size == 0) return ERROR_INVALID_DATA;
  if (!ReadFile(record, bytes, size, &count, NULL)) return GetLastError();
  if (count != size) return ERROR_INVALID_DATA;
  *length = count;
  return ERROR_SUCCESS;
}

static DWORD read_or_claim(HANDLE directory, DorkosRecord *record, BOOL claim) {
  HANDLE file;
  const DWORD sharing = claim ? 0 : FILE_SHARE_READ | FILE_SHARE_DELETE;
  DWORD error = open_record(directory, record->name, FILE_READ_DATA | (claim ? DELETE : 0),
                            sharing, FILE_OPEN, &file);
  /* A freshly published record may still have the staging handle closing. */
  if (missing(error) || error == ERROR_SHARING_VIOLATION) return ERROR_SUCCESS;
  if (error != ERROR_SUCCESS) return error;

  error = read_record(file, record->bytes, &record->read_length);
  if (error == ERROR_SUCCESS && claim) error = delete_record(file);
  return close_record(file, error);
}

static DWORD pending_record(HANDLE directory, const WCHAR *name, HANDLE *stage) {
  WCHAR pending[DORKOS_RECORD_NAME];
  if (swprintf_s(pending, ARRAYSIZE(pending), L".%ls.pending", name) < 0)
    return ERROR_INVALID_NAME;
  return open_record(directory, pending, FILE_WRITE_DATA | WRITE_OWNER | DELETE, 0, FILE_CREATE, stage);
}

static DWORD rename_record(HANDLE stage, const WCHAR *name, BOOL replace) {
  /* Keep alignment suitable for FILE_RENAME_INFO on every supported target. */
  union {
    FILE_RENAME_INFO header;
    BYTE bytes[sizeof(FILE_RENAME_INFO) + DORKOS_RECORD_NAME * sizeof(WCHAR)];
  } buffer = {0};
  FILE_RENAME_INFO *rename = &buffer.header;
  rename->FileNameLength = (DWORD)(wcslen(name) * sizeof(WCHAR));
  memcpy(buffer.bytes + offsetof(FILE_RENAME_INFO, FileName), name,
         rename->FileNameLength + sizeof(WCHAR));
  if (replace) rename->Flags = RENAME_REPLACE_EXISTING | RENAME_ALLOW_OPEN_TARGET;
  /* A simple native name with a null root stays in the opened staging file's directory. */
  IO_STATUS_BLOCK result = {0};
  const ULONG length = (ULONG)sizeof(FILE_RENAME_INFO) + rename->FileNameLength;
  const NTSTATUS status =
      NtSetInformationFile(stage, &result, rename, length,
                           replace ? RENAME_INFORMATION_EX : RENAME_INFORMATION);
  return status < 0 ? RtlNtStatusToDosError(status) : ERROR_SUCCESS;
}

static DWORD publish_record(HANDLE directory, DorkosRecord *record, BOOL replace) {
  HANDLE stage, previous = INVALID_HANDLE_VALUE;
  record->phase = "create staging record";
  DWORD error = pending_record(directory, record->name, &stage);
  if (error != ERROR_SUCCESS) return error;
  DWORD size = 0, written = 0;
  record->phase = "set owner";
  error = dorkos_set_inbox_record_owner(stage);
  if (error == ERROR_SUCCESS) {
    record->phase = "verify staging record";
    error = verify_record(stage, &size);
  }
  if (error == ERROR_SUCCESS && size != 0) error = ERROR_INVALID_DATA;
  if (error == ERROR_SUCCESS) {
    record->phase = "write staging record";
    if (!WriteFile(stage, record->bytes, record->length, &written, NULL)) error = GetLastError();
  }
  if (error == ERROR_SUCCESS && written != record->length) error = ERROR_WRITE_FAULT;
  if (error == ERROR_SUCCESS && replace) {
    record->phase = "compare ready reply";
    // Hold the verified ready record through the replacement. All reply mutations
    // also own the same pending name, so removal cannot pass between check and rename.
    error = open_record(directory, record->name, FILE_READ_DATA, FILE_SHARE_READ | FILE_SHARE_DELETE,
                        FILE_OPEN, &previous);
    if (error == ERROR_SUCCESS) {
      BYTE observed[DORKOS_RECORD_LIMIT];
      error = read_record(previous, observed, &size);
      if (error == ERROR_SUCCESS &&
          (size != record->expected_length || memcmp(observed, record->expected, size) != 0))
        error = ERROR_REVISION_MISMATCH;
    }
  }
  if (error == ERROR_SUCCESS) {
    record->phase = "rename staging record";
    error = rename_record(stage, record->name, replace);
  }
  if (error != ERROR_SUCCESS) {
    record->cleanup_error = delete_record(stage);
  } else {
    record->phase = "close published record";
  }
  if (previous != INVALID_HANDLE_VALUE) error = close_record(previous, error);
  return close_record(stage, error);
}

static DWORD remove_reply(HANDLE directory, DorkosRecord *record) {
  HANDLE stage, file;
  DWORD error = pending_record(directory, record->name, &stage);
  if (error != ERROR_SUCCESS) return error;
  error = open_record(directory, record->name, DELETE, FILE_SHARE_READ, FILE_OPEN, &file);
  if (error == ERROR_SUCCESS) {
    DWORD size = 0;
    error = verify_record(file, &size);
    if (error == ERROR_SUCCESS && size == 0) error = ERROR_INVALID_DATA;
    if (error == ERROR_SUCCESS) error = delete_record(file);
    error = close_record(file, error);
  } else if (missing(error)) {
    error = ERROR_SUCCESS;
  }
  const DWORD cleanup = delete_record(stage);
  return close_record(stage, cleanup == ERROR_SUCCESS ? error : cleanup);
}

DWORD dorkos_inbox_record(HANDLE directory, DorkosRecord *record) {
  record->phase = "operate on metadata";
  switch (record->operation) {
    case DORKOS_PUBLISH:
      return publish_record(directory, record, FALSE);
    case DORKOS_READ_REPLY:
      return read_or_claim(directory, record, FALSE);
    case DORKOS_CLAIM:
      return read_or_claim(directory, record, TRUE);
    case DORKOS_REPLACE_READY:
      return publish_record(directory, record, TRUE);
    case DORKOS_REMOVE_REPLY:
      return remove_reply(directory, record);
  }
  return ERROR_INVALID_PARAMETER;
}
