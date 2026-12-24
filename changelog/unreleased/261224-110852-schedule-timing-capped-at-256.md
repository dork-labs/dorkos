---
covers:
  - "fix(tasks): cap a schedule's cron at 256 bytes on every write"
  - "fix(tasks): show why an over-cap schedule won't run on its row"
---

### Changed

- A scheduled task's timing can now be at most 256 characters long. Real schedules are far shorter, so this changes nothing for almost everyone. A longer one is refused with "Keep the schedule to 256 characters or fewer."
- A schedule saved before this change with longer timing is kept, not deleted. It won't run until you shorten it, and its row on the Schedules page says why: "Its schedule is too long to run."
