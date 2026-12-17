# The daily release's Mac timer

GitHub starts `daily-release.yml`'s cron hours late, and some days not at all (`contributing/ci.md`, "Late and dropped schedules"). This LaunchAgent starts the run on time instead. It runs on Dorian's Mac.

## What it does

At 06:07 and 07:07 local time it runs one command:

```bash
/opt/homebrew/bin/gh workflow run daily-release.yml -R dork-labs/dorkos --ref main -f action=cut -f respect_slot=true
```

- `respect_slot=true` sends the run through the workflow's `due` job, like the cron. Before 12:07 UTC, or once any run has done today's slot, the run stops there. So it can never cut twice.
- The Mac's time zone must be US Central. 12:07 UTC is 06:07 in Chicago in winter and 07:07 in summer, so two times cover both. In summer the 06:07 run is early and stops at `due`. In winter the 07:07 run stops at `due` too, unless the 06:07 run did not finish the slot; then it is a second try, guarded the same way.
- If the Mac was asleep at the time, launchd runs it once when the Mac wakes.
- Each firing is one try, with no retry loop. If it fails, the cron and the backstop after `CLI Smoke Test` are still there.
- It always starts from `main`. The workflow also runs the cut only on `main`, and refuses `respect_slot` on any other ref.
- It uses the same `/opt/homebrew/bin/gh` and the same sign-in the agents on this Mac already use. It holds no token, adds no keychain item, turns off `gh`'s own questions (`GH_PROMPT_DISABLED=1`) and reads nothing from the keyboard (stdin is `/dev/null`). Never run `gh auth login` or any `security` command for it. `gh` keeps its sign-in in the login keychain, so the prompt to watch for is macOS asking to unlock that keychain.

**If any prompt ever shows, switch the timer off first, then ask questions:**

```bash
launchctl bootout gui/<uid>/ai.dorkos.daily-release-timer
```

The run's cut record says "scheduled (Mac)". That is display text; nothing decides anything on it.

## Install

Replace `/Users/you` with your home folder in each command. No `sudo`. To reinstall, uninstall first: `bootstrap` refuses a label that is already loaded.

```bash
mkdir -p /Users/you/.dork/logs
sed 's|__HOME__|/Users/you|g' scripts/launchd/ai.dorkos.daily-release-timer.plist > /Users/you/Library/LaunchAgents/ai.dorkos.daily-release-timer.plist
plutil -lint /Users/you/Library/LaunchAgents/ai.dorkos.daily-release-timer.plist
id -u
launchctl bootstrap gui/<uid> /Users/you/Library/LaunchAgents/ai.dorkos.daily-release-timer.plist
```

## Check it

```bash
launchctl print gui/<uid>/ai.dorkos.daily-release-timer
tail -n 20 /Users/you/.dork/logs/daily-release-timer.log
gh run list -R dork-labs/dorkos --workflow daily-release.yml --event workflow_dispatch --limit 5
```

**Run it once by hand:** `launchctl kickstart -k gui/<uid>/ai.dorkos.daily-release-timer`. The run must stop at `due` (NOT_DUE) or cut correctly. Before 12:07 UTC on a day whose slot is unused it stops at `due`; after 12:07 UTC on such a day it cuts for real, so only do that when you mean it.

## Uninstall

```bash
launchctl bootout gui/<uid>/ai.dorkos.daily-release-timer
rm /Users/you/Library/LaunchAgents/ai.dorkos.daily-release-timer.plist
```
