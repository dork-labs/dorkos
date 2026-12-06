#ifndef DORKOS_WINDOWS_RUN_CUSTODY_RELAY_COPY_H
#define DORKOS_WINDOWS_RUN_CUSTODY_RELAY_COPY_H
#include <stdint.h>

enum { DORKOS_RELAY_EOF = 0, DORKOS_RELAY_DATA = 1, DORKOS_RELAY_CANCELLED = 2,
       DORKOS_RELAY_FAILED = -1, DORKOS_RELAY_CHUNK = 65536 };
typedef struct {
  void *context;
  int (*current)(void *context);
  int (*read)(void *context, uint8_t *bytes, uint32_t capacity, uint32_t *count);
  int (*write)(void *context, const uint8_t *bytes, uint32_t length, uint32_t *count);
} DorkosRelayCopy;

/* One chunk per direction; callbacks own interruptible I/O and partial writes. */
static inline int dorkos_copy_relay(const DorkosRelayCopy *io) {
  uint8_t bytes[DORKOS_RELAY_CHUNK];
  for (;;) {
    if (!io->current(io->context)) return DORKOS_RELAY_CANCELLED;
    uint32_t count = 0;
    int result = io->read(io->context, bytes, sizeof(bytes), &count);
    if (result != DORKOS_RELAY_DATA) return result;
    if (count == 0 || count > sizeof(bytes)) return DORKOS_RELAY_FAILED;
    uint32_t offset = 0;
    while (offset < count) {
      if (!io->current(io->context)) return DORKOS_RELAY_CANCELLED;
      uint32_t written = 0;
      result = io->write(io->context, bytes + offset, count - offset, &written);
      if (result != DORKOS_RELAY_DATA) return result == DORKOS_RELAY_EOF ? DORKOS_RELAY_FAILED : result;
      if (written == 0 || written > count - offset) return DORKOS_RELAY_FAILED;
      offset += written;
    }
  }
}
#endif
