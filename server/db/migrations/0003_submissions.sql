CREATE TYPE "public"."submission_status" AS ENUM('pending', 'approved', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"to_role" "user_role",
	"to_user_id" uuid,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_recipient_check" CHECK ("notifications"."to_role" is not null or "notifications"."to_user_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_lifnr" text NOT NULL,
	"item" text NOT NULL,
	"currency" text NOT NULL,
	"price" numeric(18, 6) NOT NULL,
	"price_unit" integer NOT NULL,
	"effective_date" date NOT NULL,
	"reason" text NOT NULL,
	"reason_quality" text NOT NULL,
	"status" "submission_status" DEFAULT 'pending' NOT NULL,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"previous_price" numeric(18, 6),
	"previous_currency" text,
	"previous_price_unit" integer,
	"previous_source" text,
	"previous_ref" text,
	"change_pct" numeric,
	"flagged" boolean NOT NULL,
	"flag_reasons" text[] NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_reason" text,
	CONSTRAINT "submissions_currency_check" CHECK ("submissions"."currency" in ('MYR', 'USD', 'EUR', 'CNY')),
	CONSTRAINT "submissions_price_unit_check" CHECK ("submissions"."price_unit" in (1, 100, 1000)),
	CONSTRAINT "submissions_price_check" CHECK ("submissions"."price" > 0),
	CONSTRAINT "submissions_reason_check" CHECK (char_length("submissions"."reason") between 10 and 500)
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_role_idx" ON "notifications" USING btree ("to_role","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_idempotency_key_unique" ON "submissions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_one_pending" ON "submissions" USING btree ("supplier_lifnr","item","effective_date") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "submissions_supplier_idx" ON "submissions" USING btree ("supplier_lifnr","submitted_at");--> statement-breakpoint
CREATE INDEX "submissions_item_idx" ON "submissions" USING btree ("item","supplier_lifnr","status");--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_reason_quality_check" CHECK ("reason_quality" in ('ok', 'vague', 'doubtful'));--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_previous_source_check" CHECK ("previous_source" is null or "previous_source" in ('sap_condition', 'submission'));--> statement-breakpoint
-- History is kept: a submission is never deleted, and an update may only change the status
-- fields (status, reviewed_by, reviewed_at, review_reason), and only while it is pending.
CREATE FUNCTION submissions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'submissions are never deleted (history is kept)';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'review_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reviewed_by', 'reviewed_at', 'review_reason']) THEN
    RAISE EXCEPTION 'only the status fields of a submission can change';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a % submission cannot be changed', OLD.status;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER submissions_guard_row BEFORE UPDATE OR DELETE ON "submissions"
  FOR EACH ROW EXECUTE FUNCTION submissions_guard();--> statement-breakpoint
CREATE FUNCTION submissions_block_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'submissions are never deleted (history is kept)';
END
$$;--> statement-breakpoint
CREATE TRIGGER submissions_no_truncate BEFORE TRUNCATE ON "submissions"
  FOR EACH STATEMENT EXECUTE FUNCTION submissions_block_truncate();
