#ifndef DORKOS_WINDOWS_RUN_CUSTODY_GUARDIAN_BRIDGE_H
#define DORKOS_WINDOWS_RUN_CUSTODY_GUARDIAN_BRIDGE_H

#include <stdint.h>

typedef enum { DORKOS_BRIDGE_INVALID, DORKOS_BRIDGE_ADMITTED } DorkosBridgeAdmission;

/* Framing admission only. The guardian must prepare its own private relay
 * and authenticate both owners before it can create or resume a target. */
static inline DorkosBridgeAdmission dorkos_guardian_bridge_admission(
    uint32_t mode, uint32_t descriptor, uint32_t stdio_mask, int relay_is_pipe) {
  return mode == 1 && descriptor == 6 && stdio_mask == 6 && relay_is_pipe
           ? DORKOS_BRIDGE_ADMITTED : DORKOS_BRIDGE_INVALID;
}

#endif
