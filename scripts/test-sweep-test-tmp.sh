#!/usr/bin/env bash
# Fixtures for scripts/sweep-test-tmp.sh.
#
# Hermetic: every run points TMPDIR at a fresh fake root (marked with the
# fixture file the sweep only honours under DORKOS_TMP_SWEEP_FIXTURE_ROOT=1),
# and a stub `lsof` on PATH stands in for the machine's open-file table, so
# nothing outside the fake root is ever looked at. This sweep's failure mode is
# DELETING something, so every keep case is paired with a positive control: the
# same entry with the one protecting condition flipped, which the sweep must
# then remove. A keep case without its control could pass because the sweep
# never looked at anything.
#
# The sweep is run with /bin/bash, which on macOS is bash 3.2: that is the shell
# the launchd template runs it with, and the one a bash-4-ism would break.
set -uo pipefail
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sweep="$script_dir/sweep-test-tmp.sh"
pass=0
fail=0

work="$(mktemp -d)"
cleanup() {
  # A fixture makes a folder unreadable; give it back before removing.
  chmod -R u+rwx "$work" 2>/dev/null
  rm -rf "$work"
}
trap cleanup EXIT

# The stub lsof prints, in `-F n` field form, every path listed in
# $LSOF_STUB_OPEN (one per line). Knobs: $LSOF_STUB_FAIL makes it exit 2 with
# nothing printed; every call is logged so a fixture can prove it ran.
mkdir -p "$work/bin"
cat >"$work/bin/lsof" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$LSOF_STUB_LOG"
if [[ -n "${LSOF_STUB_FAIL:-}" ]]; then echo 'lsof: WARNING: something broke' >&2; exit 2; fi
echo p1
echo fcwd
echo n/
if [[ -s "${LSOF_STUB_OPEN:-}" ]]; then
  while IFS= read -r p; do echo f3; echo "n$p"; done <"$LSOF_STUB_OPEN"
fi
# Real lsof exits 1 for soft reasons while printing everything else.
exit "${LSOF_STUB_EXIT:-0}"
STUB
chmod +x "$work/bin/lsof"
export PATH="$work/bin:$PATH"

# An outside folder that must survive every run: symlinks point here.
outside="$work/outside"
mkdir -p "$outside/keep-me"
echo precious >"$outside/keep-me/file"

reset_root() {
  root="$work/root.$RANDOM$RANDOM"
  mkdir -p "$root"
  touch "$root/.dorkos-tmp-sweep-fixture"
  # Physical path, as the sweep resolves it (macOS mktemp hands out /var/...).
  root="$(cd -P "$root" && pwd -P)"
  : >"$work/open"
  : >"$work/lsof.log"
}

run_sweep() {
  TMPDIR="$root" DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 LSOF_STUB_OPEN="$work/open" \
    LSOF_STUB_LOG="$work/lsof.log" /bin/bash "$sweep" "$@"
}

now="$(date +%s)"
# A touch -t stamp for N hours ago, on BSD or GNU date.
stamp_hours_ago() {
  local e=$((now - $1 * 3600))
  date -r "$e" +%Y%m%d%H%M.%S 2>/dev/null || date -d "@$e" +%Y%m%d%H%M.%S
}
# Age a whole tree (contents first, so the folder's own mtime sticks).
age() { # path hours
  find "$1" -depth -exec touch -h -t "$(stamp_hours_ago "$2")" {} +
}
# An entry in the root with a little content, aged.
make_dir() { # name hours
  mkdir -p "$root/$1/sub"
  echo x >"$root/$1/sub/file"
  echo y >"$root/$1/top"
  age "$root/$1" "$2"
}
make_file() { # name hours
  echo z >"$root/$1"
  age "$root/$1" "$2"
}

present() { [[ -e "$root/$1" || -L "$root/$1" ]]; }
check() {
  if [[ "$2" == true ]]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "FAIL: $1"
  fi
}
gone() { if present "$1"; then echo false; else echo true; fi; }
kept() { if present "$1"; then echo true; else echo false; fi; }
is() { if "$@"; then echo true; else echo false; fi; }

# 1. The case this exists for: an old leftover from an allowlisted test.
reset_root
make_dir srv-err-a1B2c3 48
make_file cli-err-Zz9Yy8 48
make_dir dorkos-0037-abcdef 48
make_dir dorkos-before-108-qwerty 48
make_dir smoke-e2e-no-hooks-AbCdEf 48
run_sweep >/dev/null
check "an old allowlisted folder is removed" "$(gone srv-err-a1B2c3)"
check "an old allowlisted regular file is removed" "$(gone cli-err-Zz9Yy8)"
check "a migration-number prefix is removed" "$(gone dorkos-0037-abcdef)"
check "a dorkos-before-<n> prefix is removed" "$(gone dorkos-before-108-qwerty)"
check "a smoke-e2e-<scenario> prefix is removed" "$(gone smoke-e2e-no-hooks-AbCdEf)"
check "the sweep leaves no work folder behind" "$(is test -z "$(find "$root" -mindepth 1 -maxdepth 1 -name 'dorkos-tmp-sweep.*')")"
check "the fixture marker is untouched" "$(kept .dorkos-tmp-sweep-fixture)"

# 2. Only the allowlist, and only mkdtemp's exact shape. The control is the
#    allowlisted twin with a well-formed six-character suffix.
reset_root
for n in com.apple.foo-abcdef node-compile-cache TemporaryItems random-abcdef \
  srv-err-abcde srv-err-abcdefg srv-err-abc_ef srv-err-abc.ef xsrv-err-abcdef \
  srv-errabcdef dorkos-00370-abcdef dorkos-0037 smoke-e2e--abcdef; do
  make_dir "$n" 200
done
make_dir srv-err-abcdef 200
run_sweep >/dev/null
for n in com.apple.foo-abcdef node-compile-cache TemporaryItems random-abcdef \
  srv-err-abcde srv-err-abcdefg srv-err-abc_ef srv-err-abc.ef xsrv-err-abcdef \
  srv-errabcdef dorkos-00370-abcdef dorkos-0037; do
  check "$n is not on the allowlist's exact shape, kept" "$(kept "$n")"
done
check "...while srv-err-abcdef goes (positive control)" "$(gone srv-err-abcdef)"

# 3. Young is kept, at the top or anywhere inside. The control is the same
#    entry past the floor.
reset_root
make_dir srv-err-young1 2
make_dir srv-err-23hold 23
make_dir srv-err-25hold 25
make_dir srv-err-deepyo 48
mkdir -p "$root/srv-err-deepyo/a/b/c"
echo new >"$root/srv-err-deepyo/a/b/c/fresh"
touch -t "$(stamp_hours_ago 48)" "$root/srv-err-deepyo" "$root/srv-err-deepyo/a" "$root/srv-err-deepyo/a/b"
run_sweep >/dev/null
check "a two-hour-old folder is kept" "$(kept srv-err-young1)"
check "a 23-hour-old folder is kept under the 24 h default" "$(kept srv-err-23hold)"
check "...while a 25-hour-old one goes (positive control)" "$(gone srv-err-25hold)"
check "an old folder with one fresh file deep inside is kept" "$(kept srv-err-deepyo)"
age "$root/srv-err-deepyo" 48
run_sweep >/dev/null
check "...and goes once that file is old too (positive control)" "$(gone srv-err-deepyo)"
run_sweep --min-age-hours 1 >/dev/null
check "a lower floor removes the two-hour-old one" "$(gone srv-err-young1)"
reset_root
make_dir srv-err-25hold 25
DORKOS_TMP_SWEEP_MIN_AGE_HOURS=48 run_sweep >/dev/null
check "a higher floor from the environment keeps the 25-hour-old one" "$(kept srv-err-25hold)"

# 4. In use: an open file or a working directory anywhere under the entry keeps
#    it. The control is its neighbour nobody holds.
reset_root
make_dir route-err-openf1 48
make_dir route-err-cwd001 48
make_dir route-err-free01 48
echo "$root/route-err-openf1/sub/file" >>"$work/open"
echo "$root/route-err-cwd001" >>"$work/open"
run_sweep >/dev/null
check "a folder with an open file inside is kept" "$(kept route-err-openf1)"
check "a folder that is a process's working directory is kept" "$(kept route-err-cwd001)"
check "...while the free neighbour goes (positive control)" "$(gone route-err-free01)"
check "lsof was asked" "$(is test -s "$work/lsof.log")"
: >"$work/open"
run_sweep >/dev/null
check "...and both go once nothing holds them (positive control)" "$(is test ! -e "$root/route-err-openf1" -a ! -e "$root/route-err-cwd001")"

# 5. lsof that cannot answer removes nothing; a soft exit 1 with output is fine.
reset_root
make_dir term-ws-abc123 48
LSOF_STUB_FAIL=1 run_sweep >/dev/null 2>&1
rc=$?
check "a failed lsof exits 1" "$(is test "$rc" -eq 1)"
check "...and removes nothing" "$(kept term-ws-abc123)"
LSOF_STUB_EXIT=1 run_sweep >/dev/null 2>&1
rc=$?
check "lsof's soft exit 1 with output is not an error" "$(is test "$rc" -eq 0)"
check "...and the sweep still removes (positive control)" "$(gone term-ws-abc123)"
# No lsof at all: PATH holds only the tools the sweep needs, minus lsof.
reset_root
make_dir term-ws-abc123 48
mkdir -p "$work/nolsof"
for tool in find sed awk grep sort comm wc tr xargs du mktemp rm date head cat id chmod; do
  ln -sf "$(command -v "$tool")" "$work/nolsof/$tool"
done
TMPDIR="$root" DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 PATH="$work/nolsof" /bin/bash "$sweep" >/dev/null 2>"$work/err"
rc=$?
check "no lsof exits 1" "$(is test "$rc" -eq 1)"
check "...says why" "$(is grep -q 'lsof is not installed' "$work/err")"
check "...and removes nothing" "$(kept term-ws-abc123)"

# 6. Symlinks never lead the sweep out of the root. A top-level symlink with an
#    allowlisted name is skipped; a symlink inside a removed folder is removed
#    as a link, and what it points at survives.
reset_root
ln -s "$outside" "$root/srv-err-linked"
make_dir srv-err-haslnk 48
ln -s "$outside/keep-me" "$root/srv-err-haslnk/escape"
age "$root/srv-err-haslnk" 48
run_sweep >/dev/null
check "a top-level symlink with an allowlisted name is left alone" "$(kept srv-err-linked)"
check "...and so is what it points at" "$(is test -f "$outside/keep-me/file")"
check "a folder holding a symlink out of the root is removed" "$(gone srv-err-haslnk)"
check "...and the symlink's target survives" "$(is grep -qx precious "$outside/keep-me/file")"

# 7. A folder we cannot fully read is kept; the rest of the sweep goes on.
#    (root reads everything, so this fixture only means something as a user.)
if [[ "$(id -u)" != 0 ]]; then
  reset_root
  make_dir term-test-locked 48
  mkdir -p "$root/term-test-locked/sealed/inner"
  touch "$root/term-test-locked/sealed/inner/young"
  age "$root/term-test-locked" 48
  chmod 000 "$root/term-test-locked/sealed"
  make_dir term-test-plain1 48
  run_sweep >/dev/null 2>"$work/err"
  rc=$?
  chmod 755 "$root/term-test-locked/sealed"
  check "an unreadable subfolder keeps its entry" "$(kept term-test-locked)"
  check "...without failing the run" "$(is test "$rc" -eq 0)"
  check "...while a readable neighbour goes (positive control)" "$(gone term-test-plain1)"
fi

# 8. --dry-run removes nothing and says what it would. The control is the same
#    root swept for real.
reset_root
make_dir check-any-dryrn1 48
make_dir check-any-dryrn2 48
out="$(run_sweep --dry-run)"
check "dry run removes nothing" "$(is test -e "$root/check-any-dryrn1" -a -e "$root/check-any-dryrn2")"
check "dry run names what it would remove" "$(is grep -q 'would remove 2 check-any-\*' <<<"$out")"
check "dry run totals it" "$(is grep -q 'would remove 2 of 2 allowlisted entries' <<<"$out")"
out="$(run_sweep)"
check "...and the real run removes them (positive control)" "$(gone check-any-dryrn1)"
check "the real run logs what it removed" "$(is grep -q 'removed 2 check-any-\*' <<<"$out")"
check "the real run logs the total" "$(is grep -q 'test tmp: removed 2 of 2 allowlisted entries' <<<"$out")"

# 9. The root must be the per-user temp folder. Each refusal is exit 2 and
#    touches nothing. The fixture marker alone, or the env alone, is not enough.
reset_root
make_dir srv-err-refuse 48
env -u TMPDIR DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 LSOF_STUB_LOG="$work/lsof.log" /bin/bash "$sweep" >/dev/null 2>&1
check "TMPDIR unset is refused" "$(is test $? -eq 2)"
TMPDIR="" DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 /bin/bash "$sweep" >/dev/null 2>&1
check "TMPDIR empty is refused" "$(is test $? -eq 2)"
TMPDIR="$root" LSOF_STUB_LOG="$work/lsof.log" /bin/bash "$sweep" >/dev/null 2>&1
check "a non-/var/folders root without the fixture switch is refused" "$(is test $? -eq 2)"
rm "$root/.dorkos-tmp-sweep-fixture"
TMPDIR="$root" DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 /bin/bash "$sweep" >/dev/null 2>&1
check "the fixture switch without the marker file is refused" "$(is test $? -eq 2)"
touch "$root/.dorkos-tmp-sweep-fixture"
for bad in / /tmp "$work/does-not-exist" /var/folders "$root/srv-err-refuse"; do
  TMPDIR="$bad" /bin/bash "$sweep" >/dev/null 2>&1
  check "TMPDIR=$bad is refused" "$(is test $? -eq 2)"
done
check "...and none of them touched anything" "$(kept srv-err-refuse)"
check "...not even asking lsof" "$(is test ! -s "$work/lsof.log")"

# 10. --prefix-file adds literal prefixes from outside the repo; a bad line is
#     a usage error that removes nothing.
reset_root
make_dir extra.suite-abcdef 48
make_dir extraXsuite-abcdef 48
make_dir srv-err-withpf 48
printf '# private suites\n\n  extra.suite  # trailing comment\n' >"$work/prefixes"
run_sweep --prefix-file "$work/prefixes" >/dev/null
check "a prefix from the file is swept" "$(gone extra.suite-abcdef)"
check "...literally: its dot is not a wildcard" "$(kept extraXsuite-abcdef)"
check "...alongside the built-in list" "$(gone srv-err-withpf)"
reset_root
make_dir srv-err-badpfx 48
for line in '../evil' 'a b' 'ab' '.*' 'x|y'; do
  printf '%s\n' "$line" >"$work/prefixes"
  run_sweep --prefix-file "$work/prefixes" >/dev/null 2>&1
  check "prefix line '$line' is a usage error" "$(is test $? -eq 2)"
done
run_sweep --prefix-file "$work/no-such-file" >/dev/null 2>&1
check "an unreadable prefix file is a usage error" "$(is test $? -eq 2)"
check "...and none of them removed anything" "$(kept srv-err-badpfx)"

# 11. Bad usage is exit 2, and does nothing. Octal, junk and overflow would all
#     shrink the floor, the deleting direction.
reset_root
make_dir srv-err-usage1 3
for floor in 010 08 soon -1 2562047788015216; do
  run_sweep --min-age-hours "$floor" >/dev/null 2>&1
  check "floor $floor is a usage error" "$(is test $? -eq 2)"
  DORKOS_TMP_SWEEP_MIN_AGE_HOURS="$floor" run_sweep >/dev/null 2>&1
  check "floor $floor from the environment is a usage error" "$(is test $? -eq 2)"
done
run_sweep --delete-everything >/dev/null 2>&1
check "an unknown flag is a usage error" "$(is test $? -eq 2)"
check "...and none of them touched anything" "$(kept srv-err-usage1)"
run_sweep --min-age-hours 0 >/dev/null
check "...while a plain 0 is accepted and sweeps (positive control)" "$(gone srv-err-usage1)"

# 12. Only bash. zsh's regex and sh's syntax would each misjudge something;
#     both are refused before anything runs.
reset_root
make_dir srv-err-shells 48
for shell in zsh sh; do
  command -v "$shell" >/dev/null 2>&1 || continue
  TMPDIR="$root" DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 "$shell" "$sweep" >/dev/null 2>&1
  check "$shell refuses to run it" "$(is test $? -eq 2)"
done
check "...and removed nothing" "$(kept srv-err-shells)"

# 13. UUID-suffixed homes (the managed-browser runs' public-native-<uuid>):
#     an old free one goes, its size is logged under its prefix, and a young,
#     an open, or a badly shaped one is kept. Each keep has its control.
reset_root
u1=public-native-042dc340-1201-4dd9-bd75-29581047384f
u2=public-native-e36711ba-2732-4e8e-b853-8d2b0865c553
u3=public-native-22e76301-a528-48c2-af78-0e16cfce188d
u4=public-native-236bbf7d-f21c-4c01-ad6d-0cc9ff7afeef
make_dir "$u1" 48
mkdir -p "$root/$u1/browser/runtime/playwright-1.63.0"
echo chrome >"$root/$u1/browser/runtime/playwright-1.63.0/binary"
age "$root/$u1" 48
make_dir "$u2" 2
make_dir "$u3" 48
echo "$root/$u3/sub/file" >>"$work/open"
make_dir "$u4" 48
for n in public-native-9A1DC340-1201-4dd9-bd75-29581047384f public-native-042dc340-1201-4dd9-bd75-29581047384 \
  public-native-042dc3401201-4dd9-bd75-29581047384f public-native-abcdef public-native \
  srv-err-042dc340-1201-4dd9-bd75-29581047384f xpublic-native-042dc340-1201-4dd9-bd75-29581047384f \
  public-native-042dc340-1201-4dd9-bd75-29581047384fx public-native-042dc340-1201-4dd9-bd75-29581047384f-abcdef \
  public-native-7b1dc340-1201-4dd9-bd75-29581047384F; do
  make_dir "$n" 48
done
out="$(run_sweep)"
check "an old public-native-<uuid> home is removed, browser download and all" "$(gone "$u1")"
check "...and another (positive control for the keeps below)" "$(gone "$u4")"
check "the log names the prefix, not the UUID" "$(is grep -q 'removed 2 public-native-\*' <<<"$out")"
check "a two-hour-old public-native-<uuid> home is kept" "$(kept "$u2")"
check "a public-native-<uuid> home with an open file is kept" "$(kept "$u3")"
for n in public-native-9A1DC340-1201-4dd9-bd75-29581047384f public-native-042dc340-1201-4dd9-bd75-29581047384 \
  public-native-042dc3401201-4dd9-bd75-29581047384f public-native-abcdef public-native \
  srv-err-042dc340-1201-4dd9-bd75-29581047384f xpublic-native-042dc340-1201-4dd9-bd75-29581047384f \
  public-native-042dc340-1201-4dd9-bd75-29581047384fx public-native-042dc340-1201-4dd9-bd75-29581047384f-abcdef \
  public-native-7b1dc340-1201-4dd9-bd75-29581047384F; do
  check "$n is not an allowlisted UUID shape, kept" "$(kept "$n")"
done
: >"$work/open"
age "$root/$u2" 48
run_sweep >/dev/null
check "...the young and open ones go once old and free (positive control)" "$(is test ! -e "$root/$u2" -a ! -e "$root/$u3")"

# 14. The names added on 2026-12-26, one per group. The near misses are real
#     names that must stay: a product folder, a name one word short, and one
#     with an extra word.
reset_root
added="computer-entry-AbC123 own-plan-AbC123 gate-action-id-AbC123 doe-compact-AbC123 docs-staleness-repo-AbC123"
near="dorkos-opencode-env-AbC123 gate-action-AbC123 computer-entry-wire-AbC123 gate-action-id-AbC12 gate-action-id"
for n in $added $near; do make_dir "$n" 48; done
run_sweep >/dev/null
for n in $added; do check "$n is removed" "$(gone "$n")"; done
for n in $near; do check "$n is a near miss, kept" "$(kept "$n")"; done

# 15. Vitest caches: 21 characters, and only ssr/client folders of hash files.
#     Each keep differs from the one that goes in a single way.
reset_root
sha=0123456789abcdef0123456789abcdef01234567
make_cache() { # name hours [folder]
  mkdir -p "$root/$1/${3:-ssr}"
  echo code >"$root/$1/${3:-ssr}/$sha"
  age "$root/$1" "$2"
}
make_cache V1StGXR8_Z5jdHi6B-myT 48
make_cache -1StGXR8_Z5jdHi6B-myT 48 client
make_cache V2StGXR8_Z5jdHi6B-myT 2
make_cache V3StGXR8_Z5jdHi6B-myT 48
echo "$root/V3StGXR8_Z5jdHi6B-myT/ssr/$sha" >>"$work/open"
make_cache V4StGXR8_Z5jdHi6B-my 48
make_cache V5StGXR8_Z5jdHi6B-myTT 48
make_cache V6StGXR8.Z5jdHi6B-myT 48
make_cache V7StGXR8_Z5jdHi6B-myT 48 other
make_cache V8StGXR8_Z5jdHi6B-myT 48
echo mine >"$root/V8StGXR8_Z5jdHi6B-myT/notes.md"
make_cache V9StGXR8_Z5jdHi6B-myT 48
echo mine >"$root/V9StGXR8_Z5jdHi6B-myT/ssr/index.ts"
make_cache VaStGXR8_Z5jdHi6B-myT 48
mkdir -p "$root/VaStGXR8_Z5jdHi6B-myT/ssr/src/deep"
make_cache VbStGXR8_Z5jdHi6B-myT 48
ln -s "$outside/keep-me" "$root/VbStGXR8_Z5jdHi6B-myT/client"
mkdir -p "$root/VcStGXR8_Z5jdHi6B-myT"
make_cache VdStGXR8_Z5jdHi6B-myT 48
echo mine >"$root/VdStGXR8_Z5jdHi6B-myT/ssr/${sha%?}"
make_cache VeStGXR8_Z5jdHi6B-myT 48
echo mine >"$root/VeStGXR8_Z5jdHi6B-myT/ssr/${sha%?}z"
for n in V8 V9 Va Vb Vc Vd Ve; do age "$root/${n}StGXR8_Z5jdHi6B-myT" 48; done
out="$(run_sweep)"
check "an old Vitest cache is removed" "$(gone V1StGXR8_Z5jdHi6B-myT)"
check "...also one whose name starts with a dash" "$(gone -1StGXR8_Z5jdHi6B-myT)"
check "the log counts Vitest caches together" "$(is grep -q 'removed 2 Vitest caches (' <<<"$out")"
check "a two-hour-old Vitest cache is kept" "$(kept V2StGXR8_Z5jdHi6B-myT)"
check "a Vitest cache with an open file is kept" "$(kept V3StGXR8_Z5jdHi6B-myT)"
check "a 20-character name is kept" "$(kept V4StGXR8_Z5jdHi6B-my)"
check "a 22-character name is kept" "$(kept V5StGXR8_Z5jdHi6B-myTT)"
check "a name with a dot is kept" "$(kept V6StGXR8.Z5jdHi6B-myT)"
check "a 21-character name with another folder inside is kept" "$(kept V7StGXR8_Z5jdHi6B-myT)"
check "...with a file beside ssr is kept" "$(kept V8StGXR8_Z5jdHi6B-myT)"
check "...with a file in ssr that is no hash is kept" "$(kept V9StGXR8_Z5jdHi6B-myT)"
check "...with a folder in ssr is kept" "$(kept VaStGXR8_Z5jdHi6B-myT)"
check "...with a symlink named client is kept" "$(kept VbStGXR8_Z5jdHi6B-myT)"
check "...with nothing inside is kept" "$(kept VcStGXR8_Z5jdHi6B-myT)"
check "...with a 39-digit hash is kept" "$(kept VdStGXR8_Z5jdHi6B-myT)"
check "...with a 40-character name that is not hex is kept" "$(kept VeStGXR8_Z5jdHi6B-myT)"
: >"$work/open"
age "$root/V2StGXR8_Z5jdHi6B-myT" 48
run_sweep >/dev/null
check "...the young and open ones go once old and free (positive control)" "$(is test ! -e "$root/V2StGXR8_Z5jdHi6B-myT" -a ! -e "$root/V3StGXR8_Z5jdHi6B-myT")"

# A listing that fails proves nothing, so the entry stays. The stub fails only
# the contents check, silently; the control is the same entry with a real find.
make_cache VfStGXR8_Z5jdHi6B-myT 48
mkdir -p "$work/badfind"
printf '#!/bin/bash\ncase "$*" in */client/*) exit 1 ;; esac\nexec "%s" "$@"\n' "$(command -v find)" >"$work/badfind/find"
chmod +x "$work/badfind/find"
PATH="$work/badfind:$PATH" run_sweep >/dev/null
check "a cache whose contents could not be listed is kept" "$(kept VfStGXR8_Z5jdHi6B-myT)"
run_sweep >/dev/null
check "...and goes once they can be (positive control)" "$(gone VfStGXR8_Z5jdHi6B-myT)"

# 16. Node's compile cache loses its old files and nothing else.
reset_root
cache=node-compile-cache
ver="$cache/v24.19.0-arm64-cf738c9d-501"
mkdir -p "$root/$ver/nested" "$root/$cache/notes"
for f in "$ver/0a1b2c3d" "$ver/1a1b2c3d.wXhvEq" "$ver/2a1b2c3d" "$ver/3a1b2c3d" "$ver/README.md" \
  "$ver/nested/4a1b2c3d" "$cache/5a1b2c3d" "$cache/notes/6a1b2c3d" "$ver/8a1b2c3d.json" \
  "$ver/2a1b2c3d"$'\n'x; do make_file "$f" 48; done
touch "$root/$ver/2a1b2c3d"
ln -s "$outside/keep-me/file" "$root/$ver/7a1b2c3d"
echo "$root/$ver/3a1b2c3d" >>"$work/open"
out="$(run_sweep --dry-run)"
check "a dry run removes no cache file" "$(kept "$ver/0a1b2c3d")"
check "...and says how many it would" "$(is grep -q 'node compile cache: would remove 2 files' <<<"$out")"
out="$(run_sweep)"
check "an old cache file is removed" "$(gone "$ver/0a1b2c3d")"
check "...and an old half-written one" "$(gone "$ver/1a1b2c3d.wXhvEq")"
check "the log counts them" "$(is grep -q 'node compile cache: removed 2 files' <<<"$out")"
check "a fresh cache file is kept, even beside an old name that starts the same and has a newline" "$(kept "$ver/2a1b2c3d")"
check "an open cache file is kept" "$(kept "$ver/3a1b2c3d")"
check "a file Node did not name is kept" "$(kept "$ver/README.md")"
check "a file with another extension is kept" "$(kept "$ver/8a1b2c3d.json")"
check "a file deeper than Node writes is kept" "$(kept "$ver/nested/4a1b2c3d")"
check "a file at the top of the cache is kept" "$(kept "$cache/5a1b2c3d")"
check "a file in a folder Node did not name is kept" "$(kept "$cache/notes/6a1b2c3d")"
check "a symlink in the cache is kept" "$(kept "$ver/7a1b2c3d")"
: >"$work/open"
age "$root/$ver/2a1b2c3d" 48
run_sweep >/dev/null
check "...the fresh and open ones go once old and free (positive control)" "$(is test ! -e "$root/$ver/2a1b2c3d" -a ! -e "$root/$ver/3a1b2c3d")"
check "the version folder stays" "$(kept "$ver")"
# A cache that is itself a symlink is never entered.
reset_root
mkdir -p "$outside/cache/v24.19.0-arm64-cf738c9d-501"
echo x >"$outside/cache/v24.19.0-arm64-cf738c9d-501/0a1b2c3d"
age "$outside/cache" 48
ln -s "$outside/cache" "$root/node-compile-cache"
run_sweep >/dev/null
check "a symlinked compile cache is left alone" "$(is test -f "$outside/cache/v24.19.0-arm64-cf738c9d-501/0a1b2c3d")"

# 17. Nothing outside the root was ever touched by any fixture above.
check "the outside folder survived every run" "$(is grep -qx precious "$outside/keep-me/file")"

echo "sweep-test-tmp: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
