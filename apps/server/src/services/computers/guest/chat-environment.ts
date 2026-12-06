import { COMPUTER_CHAT_ENV_PLUGIN } from '../../../lib/computer/chat-environment.js';

const PLUGIN_ROOT = '/usr/local/share/dorkos-opencode';
const UNIT_DROP_IN = '/etc/systemd/system/dorkos-opencode.service.d';

/** Install the fixed hook while the owned guest is starting and before it accepts turns. */
export function guestChatEnvironmentProvision(): string {
  const config = JSON.stringify({ plugin: [`file://${PLUGIN_ROOT}/chat-environment.mjs`] });
  return `set -euo pipefail
stage=$(mktemp -d /run/dorkos-opencode-chat.XXXXXX)
trap 'rm -f "$stage/hook" "$stage/config" "$stage/unit" "$stage/installed"; rmdir "$stage"' EXIT
cat >"$stage/hook" <<'DORKOS_OPENCODE_HOOK'
${COMPUTER_CHAT_ENV_PLUGIN}DORKOS_OPENCODE_HOOK
cat >"$stage/config" <<'DORKOS_OPENCODE_CONFIG'
${config}
DORKOS_OPENCODE_CONFIG
cat >"$stage/unit" <<'DORKOS_OPENCODE_UNIT'
[Service]
Environment=OPENCODE_CONFIG=${PLUGIN_ROOT}/opencode.json
DORKOS_OPENCODE_UNIT
cat "$stage/hook" "$stage/config" "$stage/unit" | sha256sum >"$stage/installed"
if cmp -s "$stage/hook" ${PLUGIN_ROOT}/chat-environment.mjs &&
   cmp -s "$stage/config" ${PLUGIN_ROOT}/opencode.json &&
   cmp -s "$stage/unit" ${UNIT_DROP_IN}/chat-environment.conf &&
   cmp -s "$stage/installed" ${PLUGIN_ROOT}/installed; then
  systemctl start dorkos-opencode.service
  exit 0
fi
install -d -m 0755 ${PLUGIN_ROOT} ${UNIT_DROP_IN}
install -m 0644 "$stage/hook" ${PLUGIN_ROOT}/chat-environment.mjs
install -m 0644 "$stage/config" ${PLUGIN_ROOT}/opencode.json
install -m 0644 "$stage/unit" ${UNIT_DROP_IN}/chat-environment.conf
systemctl daemon-reload
systemctl restart dorkos-opencode.service
install -m 0644 "$stage/installed" ${PLUGIN_ROOT}/installed
`;
}
