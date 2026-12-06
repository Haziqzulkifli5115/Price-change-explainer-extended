CREATE TABLE "ai_calls" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"day" date NOT NULL,
	"request_id" text NOT NULL,
	"user_id" uuid,
	"user_role" text NOT NULL,
	"product" text NOT NULL,
	"comparison" text NOT NULL,
	"prompt_version" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(14, 8) DEFAULT '0' NOT NULL,
	"latency_ms" integer NOT NULL,
	"status" text NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_hash" text NOT NULL,
	"warnings_hash" text NOT NULL,
	"input" jsonb NOT NULL,
	"output" jsonb,
	"attempts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "ai_calls_status_check" CHECK ("ai_calls"."status" in ('ok', 'verify_failed', 'timeout', 'error', 'rate_limited', 'cost_cap', 'cache_hit')),
	CONSTRAINT "ai_calls_tokens_check" CHECK ("ai_calls"."input_tokens" >= 0 and "ai_calls"."output_tokens" >= 0 and "ai_calls"."cost_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_calls_cache_idx" ON "ai_calls" USING btree ("evidence_hash","warnings_hash","prompt_version","model","status");--> statement-breakpoint
CREATE INDEX "ai_calls_user_idx" ON "ai_calls" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "ai_calls_day_idx" ON "ai_calls" USING btree ("day");--> statement-breakpoint
-- The AI call log is append-only, like the audit log: no row is ever changed or removed.
CREATE FUNCTION "ai_calls_block_changes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ai_calls is append-only: rows are never changed or deleted';
END
$$;--> statement-breakpoint
CREATE TRIGGER "ai_calls_no_update_delete" BEFORE UPDATE OR DELETE ON "ai_calls"
  FOR EACH STATEMENT EXECUTE FUNCTION "ai_calls_block_changes"();--> statement-breakpoint
CREATE TRIGGER "ai_calls_no_truncate" BEFORE TRUNCATE ON "ai_calls"
  FOR EACH STATEMENT EXECUTE FUNCTION "ai_calls_block_changes"();
