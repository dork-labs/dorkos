-- DOR-5703: a to-do's run that ends with the to-do still open asks whoever gave it what next,
-- once per run, claimed on the started row's `reason`. Runs from before this change are marked
-- handled here, so the first pass after the upgrade does not ask about every run an install ever
-- had. A run still going at the upgrade ends without an ask; its to-do stays open as it always did.
UPDATE `todo_turns` SET `reason` = 'run ended' WHERE `status` = 'started' AND `reason` IS NULL;
