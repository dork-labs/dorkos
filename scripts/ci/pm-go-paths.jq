# pm-go-paths.jq — which of ci/pm-go-paths.json's PM cases a change touches
# (DOR-5741). queue-pm-go-label.yml (through scripts/ci/pm-go-paths.sh) labels
# a pull request with it, from main's copy of this file and of the list, so a
# branch cannot change the rule that labels it.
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
# pattern except the list's own globs.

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

# file | pm_census_hit: whether the capability pin census's changed rows change
# what an agent can call over MCP. A row is `"<id> tier=<t> area=<a>
# audience=<p> mcp=<servers>"`, `mcp=-` when no MCP server lists it. Removed
# and added rows are paired by id, so a moved row or a new comma is no change.
# It counts when a row with a server is added or removed (a renamed id is
# both), when the tier of a row that has one changes, and when `mcp=` goes from
# `-` to a server or back (an agent gains or loses the call). Area, audience,
# and which servers list it do not count. No patch (GitHub leaves it out of a
# very large answer), or a changed line that is no such row, is unknown, so it
# counts.
def pm_census_hit:
  if (.patch | type) != "string" then true
  else
    [.patch | split("\n")[] | select(test("^[+-]"))
      | {side: .[0:1], text: (.[1:] | sub("^\\s+"; "") | sub(",?\\s*$"; ""))}
      | select(.text | IN("", "[", "]") | not)
      | . + {row: ([.text | capture("^\"(?<id>[^ \"]+) tier=(?<tier>[^ \"]+) area=[^ \"]+ audience=[^ \"]+ mcp=(?<mcp>[^ \"]+)\"$")] | first)}] as $lines
    | any($lines[]; .row == null)
      or any($lines | group_by(.row.id)[];
          ([.[] | select(.side == "-") | .row] | first) as $old
          | ([.[] | select(.side == "+") | .row] | first) as $new
          | (($old // {mcp: "-"}).mcp != "-") as $had
          | (($new // {mcp: "-"}).mcp != "-") as $has
          | $had != $has or ($had and $has and $old.tier != $new.tier))
  end;

# file | pm_rows_hit(rows): the named row rule. A name this module does not
# know is an error, never a silent miss.
def pm_rows_hit($rows):
  if $rows == null then true
  elif $rows == "capability-census" then pm_census_hit
  else error("unknown rows rule: \($rows)") end;

def pm_hits($cfg):
  . as $files
  | [($cfg.cases // [])[] as $c
      | ([$files[] | pm_paths[]] | unique) as $all
      | select((($c.unlessAlso // []) | length) == 0 or (any($all[]; pm_glob_any($c.unlessAlso)) | not))
      | $files[]
      | select(any(pm_paths[]; pm_glob_any($c.paths)) and pm_rows_hit($c.rows))
      | pm_paths[]
      | select(pm_glob_any($c.paths) and (pm_glob_any($c.exclude) | not))
      | {case: $c.id, path: .}]
  | unique_by([.case, .path]) as $u
  | [($cfg.cases // [])[].id as $id | $u[] | select(.case == $id)];
