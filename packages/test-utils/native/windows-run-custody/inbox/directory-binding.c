/* The test runner and its worker can each hold a real, non-inheritable directory
 * handle. Loading this module creates nothing and starts no helper. */
#include <node_api.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>
#include "private-directory.h"
#include "private-record.h"

typedef struct {
  HANDLE directory;
  BOOL creator;
  WCHAR *path;
  size_t pending;
} InboxLease;

static const napi_type_tag lease_tag = {0xad22b00b110e4552ULL, 0xaf20488c91551339ULL};

static napi_value failure(napi_env env, const char *operation, DWORD error) {
  char message[144];
  snprintf(message, sizeof(message), "%s failed (Win32 %lu)", operation, (unsigned long)error);
  napi_throw_error(env, "DORKOS_PRIVATE_INBOX", message);
  return NULL;
}

static void finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  InboxLease *lease = data;
  if (lease->directory != INVALID_HANDLE_VALUE) CloseHandle(lease->directory);
  LocalFree(lease->path);
  LocalFree(lease);
}

static WCHAR *path_arg(napi_env env, napi_value value) {
  size_t length, copied;
  if (napi_get_value_string_utf16(env, value, NULL, 0, &length) != napi_ok ||
      length < 4 || length > 32767) {
    napi_throw_type_error(env, NULL, "Expected a canonical local Windows directory path");
    return NULL;
  }
  WCHAR *path = LocalAlloc(LMEM_FIXED, (length + 1) * sizeof(WCHAR));
  if (path == NULL) {
    failure(env, "Allocate custody path", ERROR_NOT_ENOUGH_MEMORY);
    return NULL;
  }
  if (napi_get_value_string_utf16(env, value, (char16_t *)path, length + 1, &copied) != napi_ok ||
      copied != length || wcslen(path) != length) {
    LocalFree(path);
    napi_throw_type_error(env, NULL, "Invalid custody directory path");
    return NULL;
  }
  return path;
}

static BOOL args(napi_env env, napi_callback_info info, napi_value *argv, size_t expected) {
  size_t actual = expected;
  if (napi_get_cb_info(env, info, &actual, argv, NULL, NULL) == napi_ok && actual == expected)
    return TRUE;
  napi_throw_type_error(env, NULL, "Missing custody directory argument");
  return FALSE;
}

static napi_value acquire(napi_env env, napi_callback_info info, BOOL create) {
  napi_value arg, holder;
  if (!args(env, info, &arg, 1)) return NULL;
  WCHAR *path = path_arg(env, arg);
  if (path == NULL) return NULL;
  InboxLease *lease = LocalAlloc(LMEM_FIXED, sizeof(*lease));
  if (lease == NULL) {
    LocalFree(path);
    return failure(env, "Allocate custody lease", ERROR_NOT_ENOUGH_MEMORY);
  }
  lease->creator = create;
  lease->path = path;
  lease->pending = 0;
  lease->directory = INVALID_HANDLE_VALUE;
  BOOL created = FALSE;
  DWORD error = create ? dorkos_create_inbox(path, &lease->directory, &created)
                       : dorkos_open_inbox(path, &lease->directory);
  if (error != ERROR_SUCCESS) {
    finalize(env, lease, NULL);
    /* Never clean an unverified directory by path after a partial creation. */
    if (created) return failure(env, "Verify newly created custody inbox (retained)", error);
    return failure(env, create ? "Create private custody inbox" : "Open private custody inbox", error);
  }
  if (napi_create_object(env, &holder) != napi_ok ||
      napi_type_tag_object(env, holder, &lease_tag) != napi_ok ||
      napi_wrap(env, holder, lease, finalize, NULL, NULL) != napi_ok) {
    if (create) dorkos_remove_empty_inbox(lease->directory);
    finalize(env, lease, NULL);
    return failure(env, "Wrap custody lease", ERROR_NOT_ENOUGH_MEMORY);
  }
  return holder;
}

static napi_value create_inbox(napi_env env, napi_callback_info info) {
  return acquire(env, info, TRUE);
}

static napi_value open_inbox(napi_env env, napi_callback_info info) {
  return acquire(env, info, FALSE);
}

static InboxLease *get_lease(napi_env env, napi_value value, BOOL allow_closed) {
  bool valid = false;
  InboxLease *lease = NULL;
  if (napi_check_object_type_tag(env, value, &lease_tag, &valid) != napi_ok || !valid ||
      napi_unwrap(env, value, (void **)&lease) != napi_ok || lease == NULL) {
    napi_throw_type_error(env, NULL, "Expected this module's custody directory lease");
    return NULL;
  }
  if (!allow_closed && lease->directory == INVALID_HANDLE_VALUE) {
    failure(env, "Use custody lease", ERROR_INVALID_HANDLE);
    return NULL;
  }
  return lease;
}

static napi_value verify(napi_env env, napi_callback_info info) {
  napi_value argv[2], value;
  if (!args(env, info, argv, 2)) return NULL;
  InboxLease *lease = get_lease(env, argv[0], FALSE);
  if (lease == NULL) return NULL;
  WCHAR *path = path_arg(env, argv[1]);
  if (path == NULL) return NULL;
  DWORD error = dorkos_match_inbox(lease->directory, path);
  LocalFree(path);
  if (error != ERROR_SUCCESS) return failure(env, "Verify private custody inbox", error);
  if (napi_get_undefined(env, &value) != napi_ok) return NULL;
  return value;
}

static napi_value identity(napi_env env, napi_callback_info info) {
  napi_value arg, value;
  if (!args(env, info, &arg, 1)) return NULL;
  InboxLease *lease = get_lease(env, arg, FALSE);
  if (lease == NULL) return NULL;
  FILE_ID_INFO id;
  if (!GetFileInformationByHandleEx(lease->directory, FileIdInfo, &id, sizeof(id)))
    return failure(env, "Read custody directory identity", GetLastError());
  BYTE bytes[sizeof(id.VolumeSerialNumber) + sizeof(id.FileId.Identifier)];
  memcpy(bytes, &id.VolumeSerialNumber, sizeof(id.VolumeSerialNumber));
  memcpy(bytes + sizeof(id.VolumeSerialNumber), id.FileId.Identifier, sizeof(id.FileId.Identifier));
  if (napi_create_buffer_copy(env, sizeof(bytes), bytes, NULL, &value) != napi_ok)
    return failure(env, "Copy custody directory identity", ERROR_NOT_ENOUGH_MEMORY);
  return value;
}

static napi_value release(napi_env env, napi_callback_info info, BOOL remove) {
  napi_value arg, value;
  if (!args(env, info, &arg, 1)) return NULL;
  InboxLease *lease = get_lease(env, arg, !remove);
  if (lease == NULL) return NULL;
  if (lease->pending != 0) return failure(env, "Close custody lease with active records", ERROR_BUSY);
  if (remove) {
    if (!lease->creator) return failure(env, "Remove custody inbox", ERROR_ACCESS_DENIED);
    DWORD error = dorkos_remove_empty_inbox(lease->directory);
    if (error != ERROR_SUCCESS) return failure(env, "Remove empty custody inbox", error);
  }
  if (lease->directory != INVALID_HANDLE_VALUE) {
    if (!CloseHandle(lease->directory)) return failure(env, "Close custody lease", GetLastError());
    lease->directory = INVALID_HANDLE_VALUE;
  }
  if (napi_get_undefined(env, &value) != napi_ok) return NULL;
  return value;
}

static napi_value close_inbox(napi_env env, napi_callback_info info) {
  return release(env, info, FALSE);
}

static napi_value remove_inbox(napi_env env, napi_callback_info info) {
  return release(env, info, TRUE);
}

typedef struct {
  InboxLease *lease;
  napi_ref holder;
  napi_async_work work;
  napi_deferred completion;
  DWORD error;
  DorkosRecord record;
} RecordWork;

static BOOL bounded_text(napi_env env, napi_value value, WCHAR *text, size_t capacity,
                         size_t *length) {
  size_t copied;
  return napi_get_value_string_utf16(env, value, NULL, 0, length) == napi_ok &&
      *length < capacity &&
      napi_get_value_string_utf16(env, value, (char16_t *)text, capacity, &copied) == napi_ok &&
      copied == *length && wcslen(text) == *length;
}

static BOOL record_leaf(napi_env env, napi_value kind, napi_value id, BOOL reply,
                        WCHAR *name) {
  WCHAR text[DORKOS_RECORD_ID + 1];
  size_t length;
  if (!bounded_text(env, id, text, ARRAYSIZE(text), &length) ||
      length != DORKOS_RECORD_ID || wcsspn(text, L"0123456789abcdef") != DORKOS_RECORD_ID)
    return FALSE;
  const WCHAR *prefix = L"reply";
  if (kind != NULL) {
    WCHAR input[8];
    if (!bounded_text(env, kind, input, ARRAYSIZE(input), &length)) return FALSE;
    if (reply) {
      if (wcscmp(input, prefix) != 0) return FALSE;
    } else if (wcscmp(input, L"request") == 0) prefix = L"request";
    else if (wcscmp(input, L"cancel") == 0) prefix = L"cancel";
    else return FALSE;
  }
  return swprintf_s(name, DORKOS_RECORD_NAME, L"%ls-%ls.json", prefix, text) > 0;
}

static BOOL record_bytes(napi_env env, napi_value value, BYTE *output, DWORD *count) {
  void *input;
  size_t length;
  bool buffer = false;
  if (napi_is_buffer(env, value, &buffer) != napi_ok || !buffer ||
      napi_get_buffer_info(env, value, &input, &length) != napi_ok ||
      length == 0 || length > DORKOS_RECORD_LIMIT)
    return FALSE;
  memcpy(output, input, length);
  *count = (DWORD)length;
  return TRUE;
}

static void record_execute(napi_env env, void *data) {
  (void)env;
  RecordWork *task = data;
  const InboxLease *lease = task->lease;
  task->record.phase = "verify directory";
  task->error = dorkos_match_inbox(lease->directory, lease->path);
  if (task->error == ERROR_SUCCESS)
    task->error = dorkos_inbox_record(lease->directory, &task->record);
}

static void record_free(napi_env env, RecordWork *task) {
  if (task->work != NULL) napi_delete_async_work(env, task->work);
  if (task->holder != NULL) napi_delete_reference(env, task->holder);
  LocalFree(task);
}

static void record_complete(napi_env env, napi_status status, void *data) {
  RecordWork *task = data;
  task->lease->pending--;
  napi_value result = NULL;
  if (status != napi_ok && task->error == ERROR_SUCCESS) task->error = ERROR_OPERATION_ABORTED;
  if (task->error == ERROR_SUCCESS && task->record.read_length != 0) {
    if (napi_create_buffer_copy(env, task->record.read_length, task->record.bytes, NULL, &result) !=
        napi_ok)
      task->error = ERROR_NOT_ENOUGH_MEMORY;
  } else if (task->error == ERROR_SUCCESS && napi_get_undefined(env, &result) != napi_ok) {
    task->error = ERROR_INVALID_DATA;
  }

  if (task->error == ERROR_SUCCESS) {
    napi_resolve_deferred(env, task->completion, result);
  } else {
    char message[160];
    napi_value code, label;
    const char *phase = task->record.phase ? task->record.phase : "complete metadata operation";
    snprintf(message, sizeof(message), "Could not %s (Win32 %lu, cleanup %lu)", phase,
             (unsigned long)task->error, (unsigned long)task->record.cleanup_error);
    if (napi_create_string_utf8(env, "DORKOS_PRIVATE_INBOX", NAPI_AUTO_LENGTH, &code) == napi_ok &&
        napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &label) == napi_ok &&
        napi_create_error(env, code, label, &result) == napi_ok)
      napi_reject_deferred(env, task->completion, result);
  }
  record_free(env, task);
}

static napi_value record_call(napi_env env, napi_callback_info info) {
  napi_value argv[5], promise, name;
  size_t count = ARRAYSIZE(argv);
  void *data;
  if (napi_get_cb_info(env, info, &count, argv, NULL, &data) != napi_ok || count < 2) {
    napi_throw_type_error(env, NULL, "Missing custody record argument");
    return NULL;
  }
  const DorkosRecordOperation operation = *(const DorkosRecordOperation *)data;
  InboxLease *lease = get_lease(env, argv[0], FALSE);
  if (lease == NULL) return NULL;

  const BOOL publish = operation == DORKOS_PUBLISH;
  const BOOL claim = operation == DORKOS_CLAIM;
  const BOOL replace = operation == DORKOS_REPLACE_READY;
  const BOOL has_kind = publish || claim;
  const BOOL reply = !has_kind || (publish && lease->creator);
  const size_t expected = publish || replace ? 4 : claim ? 3 : 2;
  if (count != expected) {
    napi_throw_type_error(env, NULL, "Invalid custody record arguments");
    return NULL;
  }
  if (!lease->creator && (claim || replace || operation == DORKOS_REMOVE_REPLY))
    return failure(env, "Use creator-only custody record operation", ERROR_ACCESS_DENIED);
  RecordWork *task = LocalAlloc(LPTR, sizeof(*task));
  if (task == NULL) return failure(env, "Allocate custody record", ERROR_NOT_ENOUGH_MEMORY);
  task->lease = lease;
  DorkosRecord *record = &task->record;
  record->operation = operation;
  if (!record_leaf(env, has_kind ? argv[1] : NULL, argv[has_kind ? 2 : 1], reply, record->name) ||
      ((publish || replace) && !record_bytes(env, argv[count - 1], record->bytes, &record->length)) ||
      (replace && !record_bytes(env, argv[2], record->expected, &record->expected_length))) {
    record_free(env, task);
    napi_throw_type_error(env, NULL, "Invalid custody record identifier or bounded bytes");
    return NULL;
  }
  if (napi_create_reference(env, argv[0], 1, &task->holder) != napi_ok ||
      napi_create_string_utf8(env, "DorkOS custody record", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_promise(env, &task->completion, &promise) != napi_ok ||
      napi_create_async_work(env, NULL, name, record_execute, record_complete, task, &task->work) !=
          napi_ok ||
      napi_queue_async_work(env, task->work) != napi_ok) {
    record_free(env, task);
    return failure(env, "Queue custody record work", ERROR_NOT_ENOUGH_MEMORY);
  }
  lease->pending++;
  return promise;
}

static napi_value init(napi_env env, napi_value exports) {
  static DorkosRecordOperation publish = DORKOS_PUBLISH;
  static DorkosRecordOperation read_reply = DORKOS_READ_REPLY;
  static DorkosRecordOperation claim = DORKOS_CLAIM;
  static DorkosRecordOperation replace = DORKOS_REPLACE_READY;
  static DorkosRecordOperation remove_reply = DORKOS_REMOVE_REPLY;
  const napi_property_descriptor methods[] = {
    {"create", NULL, create_inbox, NULL, NULL, NULL, napi_default, NULL},
    {"open", NULL, open_inbox, NULL, NULL, NULL, napi_default, NULL},
    {"verify", NULL, verify, NULL, NULL, NULL, napi_default, NULL},
    {"identity", NULL, identity, NULL, NULL, NULL, napi_default, NULL},
    {"close", NULL, close_inbox, NULL, NULL, NULL, napi_default, NULL},
    {"removeEmpty", NULL, remove_inbox, NULL, NULL, NULL, napi_default, NULL},
    {"writeRecord", NULL, record_call, NULL, NULL, NULL, napi_default, &publish},
    {"readReply", NULL, record_call, NULL, NULL, NULL, napi_default, &read_reply},
    {"claimRecord", NULL, record_call, NULL, NULL, NULL, napi_default, &claim},
    {"replaceReadyReply", NULL, record_call, NULL, NULL, NULL, napi_default, &replace},
    {"removeReply", NULL, record_call, NULL, NULL, NULL, napi_default, &remove_reply}
  };
  if (napi_define_properties(env, exports, ARRAYSIZE(methods), methods) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
