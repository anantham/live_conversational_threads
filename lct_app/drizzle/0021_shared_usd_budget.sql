CREATE TABLE `lct_shared_budget_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`created_at` integer NOT NULL,
	`reserved_usd` real NOT NULL,
	`actual_usd` real,
	`settled_at` integer,
	CONSTRAINT "lct_shared_budget_kind_check" CHECK("lct_shared_budget_ledger"."kind" in ('map','stt')),
	CONSTRAINT "lct_shared_budget_reserved_check" CHECK("lct_shared_budget_ledger"."reserved_usd" >= 0),
	CONSTRAINT "lct_shared_budget_actual_check" CHECK("lct_shared_budget_ledger"."actual_usd" is null or "lct_shared_budget_ledger"."actual_usd" >= 0)
);
--> statement-breakpoint
CREATE INDEX `idx_lct_shared_budget_created` ON `lct_shared_budget_ledger` (`created_at`);