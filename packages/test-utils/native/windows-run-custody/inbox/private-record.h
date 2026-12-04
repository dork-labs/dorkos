#ifndef DORKOS_PRIVATE_RECORD_H
#define DORKOS_PRIVATE_RECORD_H

#include <windows.h>

#define DORKOS_RECORD_ID 32
#define DORKOS_RECORD_LIMIT 4096
/* The longest leaf is ".request-<id>.json.pending", including its terminator. */
#define DORKOS_RECORD_NAME 55

typedef enum {
  DORKOS_PUBLISH,
  DORKOS_READ_REPLY,
  DORKOS_CLAIM,
  DORKOS_REPLACE_READY,
  DORKOS_REMOVE_REPLY
} DorkosRecordOperation;

typedef struct {
  DorkosRecordOperation operation;
  WCHAR name[DORKOS_RECORD_NAME];
  DWORD length;
  BYTE bytes[DORKOS_RECORD_LIMIT];
  DWORD expected_length;
  BYTE expected[DORKOS_RECORD_LIMIT];
  DWORD read_length;
  const char *phase;
  DWORD cleanup_error;
} DorkosRecord;

/* The binding supplies a verified inbox directory and one fixed protocol leaf. */
DWORD dorkos_inbox_record(HANDLE directory, DorkosRecord *record);

#endif
