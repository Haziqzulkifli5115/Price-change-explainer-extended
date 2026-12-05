CREATE TABLE "bom_lines" (
	"product" text NOT NULL,
	"position" text NOT NULL,
	"component" text NOT NULL,
	"qty" numeric(12, 3) NOT NULL,
	"uom" text NOT NULL,
	"valid_from" date,
	"source_line" integer NOT NULL,
	CONSTRAINT "bom_lines_product_position_pk" PRIMARY KEY("product","position")
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"from_currency" text NOT NULL,
	"to_currency" text NOT NULL,
	"valid_from" date NOT NULL,
	"rate" numeric(12, 6) NOT NULL,
	"rate_type" text NOT NULL,
	"source_line" integer NOT NULL,
	CONSTRAINT "fx_rates_from_currency_to_currency_valid_from_rate_type_pk" PRIMARY KEY("from_currency","to_currency","valid_from","rate_type")
);
--> statement-breakpoint
CREATE TABLE "import_issues" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"item" text,
	"vendor" text,
	"message" text NOT NULL,
	"source_file" text,
	"source_sheet" text,
	"source_row" integer
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"exports_dir" text NOT NULL,
	"company_dir" text NOT NULL,
	"costing_date" date,
	"file_hashes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"row_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"issue_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "materials" (
	"matnr" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"material_group" text NOT NULL,
	"description" text NOT NULL,
	"uom" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "old_bom_headers" (
	"product" text PRIMARY KEY NOT NULL,
	"fiscal_year" integer NOT NULL,
	"costing_date" date NOT NULL,
	"total_material_cost" numeric(18, 6) NOT NULL,
	"labour" numeric(18, 6) NOT NULL,
	"overhead" numeric(18, 6) NOT NULL,
	"total_product_cost" numeric(18, 6) NOT NULL,
	"source_file" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "old_bom_lines" (
	"product" text NOT NULL,
	"position" text NOT NULL,
	"component" text NOT NULL,
	"qty" numeric(12, 3) NOT NULL,
	"uom" text NOT NULL,
	"unit_cost_avg" numeric(18, 6) NOT NULL,
	"ext_cost" numeric(18, 6) NOT NULL,
	"source_file" text NOT NULL,
	"source_sheet" text NOT NULL,
	"source_row" integer NOT NULL,
	CONSTRAINT "old_bom_lines_product_position_pk" PRIMARY KEY("product","position")
);
--> statement-breakpoint
CREATE TABLE "old_bom_supplier_prices" (
	"id" serial PRIMARY KEY NOT NULL,
	"product" text NOT NULL,
	"component" text NOT NULL,
	"supplier_name_raw" text NOT NULL,
	"vendor_lifnr" text,
	"currency" text NOT NULL,
	"price" numeric(18, 6) NOT NULL,
	"price_unit" integer NOT NULL,
	"myr_per_unit" numeric(18, 6) NOT NULL,
	"source_file" text NOT NULL,
	"source_row" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_conditions" (
	"id" serial PRIMARY KEY NOT NULL,
	"vendor" text NOT NULL,
	"material" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date NOT NULL,
	"currency" text NOT NULL,
	"price_unit" integer NOT NULL,
	"uom" text NOT NULL,
	"sap_price_2dp" numeric(18, 6) NOT NULL,
	"full_price" numeric(18, 6) NOT NULL,
	"full_price_source" text NOT NULL,
	"source_file" text NOT NULL,
	"source_line" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_list_rows" (
	"id" serial PRIMARY KEY NOT NULL,
	"item" text NOT NULL,
	"supplier_name_raw" text NOT NULL,
	"vendor_lifnr" text,
	"origin_raw" text,
	"is_fixed_supplier" boolean NOT NULL,
	"effective_date" date,
	"currency" text,
	"price_unit" integer,
	"price_unit_source" text NOT NULL,
	"price" numeric(18, 6),
	"old_price" numeric(18, 6),
	"remark_raw" text,
	"remark_quality" text NOT NULL,
	"is_pending_reply" boolean NOT NULL,
	"received_date" date,
	"source_file" text NOT NULL,
	"source_sheet" text NOT NULL,
	"source_row" integer NOT NULL,
	"layout" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sap_costed_lines" (
	"product" text NOT NULL,
	"position" text NOT NULL,
	"component" text NOT NULL,
	"qty" numeric(12, 3) NOT NULL,
	"unit_cost" numeric(18, 6) NOT NULL,
	"value" numeric(18, 6) NOT NULL,
	"currency" text NOT NULL,
	"source_line" integer NOT NULL,
	CONSTRAINT "sap_costed_lines_product_position_pk" PRIMARY KEY("product","position")
);
--> statement-breakpoint
CREATE TABLE "sap_costed_totals" (
	"product" text PRIMARY KEY NOT NULL,
	"material_cost" numeric(18, 6) NOT NULL,
	"currency" text NOT NULL,
	"costing_date" date,
	"source_line" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"lifnr" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"country" text,
	"city" text,
	"default_currency" text,
	"known_in_sap" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_issues" ADD CONSTRAINT "import_issues_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "price_conditions_key" ON "price_conditions" USING btree ("vendor","material","valid_from");