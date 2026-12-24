# pm-go-paths.jq — which of ci/pm-go-paths.json's PM cases a change touches
# (DOR-5741). One rule for both readers: queue-pm-go-label.yml (through
# scripts/ci/pm-go-paths.sh) labels a pull request with it, and
# scripts/release-gate.sh reads main's copy of this file and of the list
# through the contents API, so neither a branch nor a release checkout can
# change the rule that grades it.
#
#   include "pm-go-paths"; pm_hits($cfg)
#
# Input: the change's files, an array of {filename, previous_filename?, patch?}
# as GitHub's pull-request files and commit APIs give them. $cfg is the parsed
# list. Output: [{case, path}], one per case and matching path, in list order.
# A rename counts under both its old and its new path.
#
# Globs are matched against the whole path: `**/` is any number of folders,
# `**` anything, `*` and `?` stay inside one folder; every other character is
# itself (the site's `(public)` folders included). Nothing read is used as a
# pattern except the list's own globs and `lines` regex.

def pm_glob_re:
  "^" + ([scan("\\*\\*/|\\*\\*|\\*|\\?|.")]
    | map(if . == "**/" then "(.*/)?"
          elif . == "**" then ".*"
          elif . == "*" then "[^/]*"
          elif . == "?" then "[^/]"
          elif test("[.+()\\[\\]{}^$|\\\\]") then "\\" + .
          else . end)
    | join("")) + "$";

# path | pm_glob_any(globs): whether the path matches any glob.
def pm_glob_any($globs): . as $p | any(($globs // [])[]; . as $g | $p | test($g | pm_glob_re));

# file | pm_paths: the paths a file counts under (both sides of a rename).
def pm_paths: [.filename, (.previous_filename // empty)] | map(select(type == "string" and . != "")) | unique;

# file | pm_lines_hit(re): an added or removed line matches, or GitHub sent no
# patch (a very large file), so its content is unknown and counts.
def pm_lines_hit($re):
  if (.patch | type) != "string" then true
  else any(.patch | split("\n")[]; test("^[+-]") and test($re)) end;

def pm_hits($cfg):
  . as $files
  | [($cfg.cases // [])[] as $c
      | ([$files[] | pm_paths[]] | unique) as $all
      | select((($c.unlessAlso // []) | length) == 0 or (any($all[]; pm_glob_any($c.unlessAlso)) | not))
      | $files[]
      | select(($c.lines // null) == null or pm_lines_hit($c.lines))
      | pm_paths[]
      | select(pm_glob_any($c.paths) and (pm_glob_any($c.exclude) | not))
      | {case: $c.id, path: .}]
  | unique_by([.case, .path]) as $u
  | [($cfg.cases // [])[].id as $id | $u[] | select(.case == $id)];
