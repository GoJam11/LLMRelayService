ALTER TABLE `console_providers` ADD `pricing_config_json` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `console_requests` ADD `cost_snapshot_json` text;--> statement-breakpoint
ALTER TABLE `model_metadata_overrides` ADD `pricing_config_json` text;