CREATE TABLE `change_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`receipt_id` integer NOT NULL,
	`timestamp` text NOT NULL,
	`author_id` integer NOT NULL,
	`action` text NOT NULL,
	`field` text,
	`old_value` text,
	`new_value` text,
	FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`telegram_user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "change_log_action_valid" CHECK("change_log"."action" IN ('created', 'handed_over', 'edited', 'deleted', 'restored', 'photo_replaced'))
);
--> statement-breakpoint
CREATE INDEX `change_log_receipt_id_index` ON `change_log` (`receipt_id`);--> statement-breakpoint
CREATE TABLE `media_types` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_types_name_unique` ON `media_types` (`name`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event` text NOT NULL,
	`receipt_id` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`telegram_message_id` integer,
	`created_at` text NOT NULL,
	`sent_at` text,
	FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "outbox_event_valid" CHECK("outbox"."event" IN ('intake', 'handed_over', 'own_media_handed_over')),
	CONSTRAINT "outbox_status_valid" CHECK("outbox"."status" IN ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `outbox_status_index` ON `outbox` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_receipt_event_unique` ON `outbox` (`receipt_id`,`event`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`telegram_user_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_normalized_name_unique` ON `projects` (`normalized_name`);--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`media_type_id` integer NOT NULL,
	`quantity` integer NOT NULL,
	`project_id` integer NOT NULL,
	`naming` text,
	`intake_date` text,
	`intake_author_id` integer,
	`intake_note` text,
	`handover_date` text,
	`handover_author_id` integer,
	`handover_note` text,
	`photo_path` text,
	`created_at` text NOT NULL,
	`deleted_at` text,
	`deleted_by` integer,
	FOREIGN KEY (`media_type_id`) REFERENCES `media_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`intake_author_id`) REFERENCES `users`(`telegram_user_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`handover_author_id`) REFERENCES `users`(`telegram_user_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`telegram_user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "receipts_kind_valid" CHECK("receipts"."kind" IN ('intake', 'own_media')),
	CONSTRAINT "receipts_quantity_at_least_one" CHECK("receipts"."quantity" >= 1)
);
--> statement-breakpoint
CREATE INDEX `receipts_project_id_index` ON `receipts` (`project_id`);--> statement-breakpoint
CREATE INDEX `receipts_handover_date_index` ON `receipts` (`handover_date`);