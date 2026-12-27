ALTER TABLE "console_providers" ADD COLUMN "pricing_config_json" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "console_requests" ADD COLUMN "cost_snapshot_json" text;--> statement-breakpoint
ALTER TABLE "model_metadata_overrides" ADD COLUMN "pricing_config_json" text;