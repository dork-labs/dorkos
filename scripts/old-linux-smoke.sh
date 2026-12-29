#!/usr/bin/env bash
# Prove what an update does on a Linux whose C library is unusual (DOR-5786).
# Runs inside a container, from cli-smoke-test.yml. On Debian 11, whose glibc is
# too old for our SQLite binary:
#   1. the last DorkOS that supports it starts, and writes its data;
#   2. after an update, DorkOS stops with a plain message and leaves that data
#      byte for byte the same;
#   3. the command in the message goes back to a DorkOS that starts on it.
# On Alpine, which has no glibc, the new DorkOS just starts.
# Usage: old-linux-smoke.sh <packed dorkos .tgz>
set -euo pipefail

export DO_NOT_TRACK=1
export DORK_HOME=/tmp/old-linux-home
tarball="$1"
port=4242

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

printf '#!/bin/sh\necho "claude mock 1.0.0"\n' >/usr/local/bin/claude
chmod +x /usr/local/bin/claude

# Dependencies at least a day old, as in the other CLI smoke jobs (DOR-5609).
before="$(node -p 'new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()')"

install_new() {
  npm install -g --no-fund --no-audit --before="$before" "$tarball"
}

refuses() {
  local status=0
  dorkos --port "$port" >/tmp/refusal.txt 2>&1 || status=$?
  cat /tmp/refusal.txt
  [ "$status" -eq "$1" ] || fail "expected exit $1, got $status"
  grep -q 'This version of Linux is too old for DorkOS' /tmp/refusal.txt || fail 'no plain message'
  grep -q "You have $glibc" /tmp/refusal.txt || fail 'the message does not name this glibc'
}

starts() {
  dorkos --port "$port" >/tmp/server.txt 2>&1 &
  local pid=$!
  for _ in $(seq 60); do
    if curl -sf "http://localhost:$port/api/health"; then
      echo
      kill "$pid"
      wait "$pid" || true
      return
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  cat /tmp/server.txt
  fail 'DorkOS did not start'
}

# Runs one statement on DorkOS's database with the installed DorkOS's own SQLite.
sql() {
  node -e '
    const { createRequire } = require("node:module");
    const Database = createRequire(process.argv[1] + "/dorkos/package.json")("better-sqlite3");
    const db = new Database(process.argv[2], { fileMustExist: true });
    const statement = db.prepare(process.argv[3]);
    if (statement.reader) console.log(statement.pluck().get());
    else statement.run();
    db.close();
  ' "$(npm root -g)" "$DORK_HOME/dork.db" "$1"
}

if [ -e /etc/alpine-release ]; then
  echo '=== The new DorkOS on Alpine ==='
  install_new
  starts
  echo 'Alpine check passed.'
  exit 0
fi

glibc="$(getconf GNU_LIBC_VERSION | cut -d' ' -f2)"
[ "$(printf '%s\n' "$glibc" 2.34 | sort -V | head -n1)" != 2.34 ] ||
  fail "this image has glibc $glibc, which DorkOS supports, so it proves nothing"

echo "=== 1. DorkOS 0.167.0 on glibc $glibc ==="
# No publish-age cutoff on the two installs of 0.167.0: this is the command the
# message gives a person, run as they would run it.
npm install -g --no-fund --no-audit dorkos@0.167.0
starts
sql 'CREATE TABLE old_linux_check (note TEXT)'
sql "INSERT INTO old_linux_check VALUES ('still here')"
data() { (cd "$DORK_HOME" && find . -type f -exec sha256sum {} + | sort -k2); }
data >/tmp/before.txt
grep -q ' ./dork.db$' /tmp/before.txt || fail 'there is no database to protect'

echo '=== 2. Update ==='
install_new
refuses 1
# As a systemd service, any other exit code restarts it forever.
INVOCATION_ID=old-linux-smoke refuses 0
data | diff /tmp/before.txt - || fail 'the refusal changed the data folder'

echo '=== 3. Go back, with the command from the message ==='
back="$(grep -oE 'npm install -g dorkos@[0-9]+\.[0-9]+\.[0-9]+' /tmp/refusal.txt)"
$back
starts
[ "$(sql 'SELECT note FROM old_linux_check')" = 'still here' ] || fail 'the data is gone'

echo "Old Linux check passed: refused on glibc $glibc, and '$back' starts on the same data."
