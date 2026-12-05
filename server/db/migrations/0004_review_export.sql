CREATE TABLE "notification_reads" (
	"notification_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_reads_notification_id_user_id_pk" PRIMARY KEY("notification_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "sap_export_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_count" integer NOT NULL,
	"file_sha256" text NOT NULL,
	"file_name" text NOT NULL,
	"content" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_issues" ADD COLUMN "submission_id" uuid;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_price" numeric(18, 6);--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_currency" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_price_unit" integer;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_source" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_ref" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_previous_valid_since" date;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_change_pct" numeric;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "approved_flag_reasons" text[];--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "exported_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "sap_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "sap_confirmed_run_id" integer;--> statement-breakpoint
ALTER TABLE "notification_reads" ADD CONSTRAINT "notification_reads_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reads" ADD CONSTRAINT "notification_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sap_export_batches" ADD CONSTRAINT "sap_export_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_exported_batch_id_sap_export_batches_id_fk" FOREIGN KEY ("exported_batch_id") REFERENCES "public"."sap_export_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_sap_confirmed_run_id_import_runs_id_fk" FOREIGN KEY ("sap_confirmed_run_id") REFERENCES "public"."import_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_issues_run_idx" ON "import_issues" USING btree ("run_id","type");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("to_user_id","created_at");--> statement-breakpoint
CREATE INDEX "submissions_export_idx" ON "submissions" USING btree ("exported_batch_id") WHERE exported_batch_id is not null;--> statement-breakpoint
-- Decision columns change only while a submission is pending (pending -> approved / rejected /
-- withdrawn). The SAP columns are set once each, and only on an approved submission. Nothing else
-- of a submission ever changes, and it is never deleted.
CREATE OR REPLACE FUNCTION submissions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  decision text[] := ARRAY['status', 'reviewed_by', 'reviewed_at', 'review_reason', 'decision_note',
    'approved_previous_price', 'approved_previous_currency', 'approved_previous_price_unit',
    'approved_previous_source', 'approved_previous_ref', 'approved_previous_valid_since',
    'approved_change_pct', 'approved_flag_reasons'];
  sap text[] := ARRAY['exported_batch_id', 'sap_confirmed_at', 'sap_confirmed_run_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'submissions are never deleted (history is kept)';
  END IF;
  IF (to_jsonb(NEW) - decision - sap) IS DISTINCT FROM (to_jsonb(OLD) - decision - sap) THEN
    RAISE EXCEPTION 'only the status fields of a submission can change';
  END IF;
  IF (to_jsonb(NEW) - sap) IS DISTINCT FROM (to_jsonb(OLD) - sap) AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a % submission cannot be changed', OLD.status;
  END IF;
  IF NEW.exported_batch_id IS DISTINCT FROM OLD.exported_batch_id THEN
    IF OLD.exported_batch_id IS NOT NULL THEN
      RAISE EXCEPTION 'a submission is exported to SAP only once';
    END IF;
    IF OLD.status <> 'approved' THEN
      RAISE EXCEPTION 'only an approved submission can be exported to SAP';
    END IF;
  END IF;
  IF NEW.sap_confirmed_at IS DISTINCT FROM OLD.sap_confirmed_at
     OR NEW.sap_confirmed_run_id IS DISTINCT FROM OLD.sap_confirmed_run_id THEN
    IF OLD.sap_confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'a submission is confirmed in SAP only once';
    END IF;
    IF OLD.exported_batch_id IS NULL OR NEW.sap_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'only an exported submission can be confirmed in SAP';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE FUNCTION sap_export_batches_block_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'SAP export batches are never changed or deleted';
END
$$;--> statement-breakpoint
CREATE TRIGGER sap_export_batches_no_change BEFORE UPDATE OR DELETE ON "sap_export_batches"
  FOR EACH ROW EXECUTE FUNCTION sap_export_batches_block_changes();--> statement-breakpoint
CREATE TRIGGER sap_export_batches_no_truncate BEFORE TRUNCATE ON "sap_export_batches"
  FOR EACH STATEMENT EXECUTE FUNCTION sap_export_batches_block_changes();
