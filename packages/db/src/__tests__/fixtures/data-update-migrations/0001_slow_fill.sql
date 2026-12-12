-- Made-up and slow on purpose: about a million rows that spill to the write-ahead log,
-- then a loop that only burns time, so a test can stop the process inside this step.
CREATE TABLE `filler` (`n` integer NOT NULL, `pad` text);--> statement-breakpoint
INSERT INTO `filler` WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1000000) SELECT x, hex(randomblob(16)) FROM c;--> statement-breakpoint
INSERT INTO `filler` WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 25000000) SELECT x, NULL FROM c WHERE x % 5000000 = 0;
