import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

// Money and rates are always NUMERIC (exact decimals). Drizzle returns them as strings;
// arithmetic is done with decimal.js, never with JS numbers.
const price = (name: string) => numeric(name, { precision: 18, scale: 6 })
const rate = (name: string) => numeric(name, { precision: 12, scale: 6 })
const qty = (name: string) => numeric(name, { precision: 12, scale: 3 })
// Dates without a time are kept as 'YYYY-MM-DD' strings so no time zone can shift them.
const day = (name: string) => date(name, { mode: 'string' })

// ---------------------------------------------------------------------------
// Application accounts
// ---------------------------------------------------------------------------

export const userRole = pgEnum('user_role', ['supplier', 'item_manager', 'procurement', 'admin'])

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Stored lower-case; the unique index below stops two accounts with the same email.
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    // argon2/bcrypt hash only, never the password itself.
    passwordHash: text('password_hash').notNull(),
    role: userRole('role').notNull(),
    // SAP vendor number (LFA1.LIFNR, 10 digits) for supplier accounts; null for staff.
    supplierLifnr: text('supplier_lifnr'),
    isActive: boolean('is_active').notNull().default(true),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    // Copied into the session cookie at sign-in. Bumped when the account is disabled, its password
    // changes or its role changes; a cookie with an older number is refused on the next request.
    sessionVersion: integer('session_version').notNull().default(1),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  table => [uniqueIndex('users_email_unique').on(table.email)],
)

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
export type UserRole = (typeof userRole.enumValues)[number]

// ---------------------------------------------------------------------------
// Audit log (PR-4): who did what, when, with the values before and after.
// Append-only, enforced by the database: a trigger (migration 0002) raises an error on
// UPDATE, DELETE and TRUNCATE. Never holds passwords, hashes or session data
// (server/utils/audit.ts strips them).
// ---------------------------------------------------------------------------

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  actorUserId: uuid('actor_user_id'), // null for a failed sign-in with an unknown email, or a script
  actorRole: text('actor_role'),
  action: text('action').notNull(), // e.g. login_success, user_created
  entityType: text('entity_type'), // e.g. user
  entityId: text('entity_id'),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  reason: text('reason'),
  requestId: text('request_id'),
})
export type AuditRow = typeof auditLog.$inferSelect

// ---------------------------------------------------------------------------
// Price submissions: a supplier's new price for one item from an effective date.
// History is kept: rows are never deleted and only the status fields ever change (pending ->
// approved / rejected / withdrawn), enforced by triggers in migration 0003.
// ---------------------------------------------------------------------------

export const submissionStatus = pgEnum('submission_status', ['pending', 'approved', 'rejected', 'withdrawn'])
export type SubmissionStatus = (typeof submissionStatus.enumValues)[number]

export const submissions = pgTable('submissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  // From the signed-in supplier's account, never from the request.
  supplierLifnr: text('supplier_lifnr').notNull(),
  item: text('item').notNull(),
  currency: text('currency').notNull(),
  price: price('price').notNull(),
  priceUnit: integer('price_unit').notNull(),
  // Calendar date in Malaysia time; the price applies from 00:00 MYT that day (docs/time-zones.md).
  effectiveDate: day('effective_date').notNull(),
  reason: text('reason').notNull(),
  reasonQuality: text('reason_quality', { enum: ['ok', 'vague', 'doubtful'] }).notNull(),
  status: submissionStatus('status').notNull().default('pending'),
  submittedBy: uuid('submitted_by').notNull().references(() => users.id),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  idempotencyKey: uuid('idempotency_key').notNull(),
  // Snapshot of the price this one replaces, taken at submission time (null: there was none).
  previousPrice: price('previous_price'),
  previousCurrency: text('previous_currency'),
  previousPriceUnit: integer('previous_price_unit'),
  previousSource: text('previous_source', { enum: ['sap_condition', 'submission'] }),
  previousRef: text('previous_ref'), // price_conditions.id or submissions.id
  // Change in MYR per 1 unit at the latest exchange rates, in percent (2 decimals).
  changePct: numeric('change_pct'),
  flagged: boolean('flagged').notNull(),
  flagReasons: text('flag_reasons').array().notNull(),
  reviewedBy: uuid('reviewed_by').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  // Rejection reason (shown to the supplier); null for an approval.
  reviewReason: text('review_reason'),
  // The item manager's note on an approval (internal; required when the submission is flagged).
  decisionNote: text('decision_note'),
  // The price in force RECOMPUTED at approval time (it can differ from the snapshot above when
  // another price was approved in between), with the change and flags recomputed against it.
  approvedPreviousPrice: price('approved_previous_price'),
  approvedPreviousCurrency: text('approved_previous_currency'),
  approvedPreviousPriceUnit: integer('approved_previous_price_unit'),
  approvedPreviousSource: text('approved_previous_source', { enum: ['sap_condition', 'submission'] }),
  approvedPreviousRef: text('approved_previous_ref'),
  approvedPreviousValidSince: day('approved_previous_valid_since'),
  approvedChangePct: numeric('approved_change_pct'),
  approvedFlagReasons: text('approved_flag_reasons').array(),
  // SAP hand-over: the export batch it was put in, and the import run that found it in SAP.
  // Each can be set once, only on an approved submission (trigger in migration 0004).
  exportedBatchId: uuid('exported_batch_id').references(() => sapExportBatches.id),
  sapConfirmedAt: timestamp('sap_confirmed_at', { withTimezone: true }),
  sapConfirmedRunId: integer('sap_confirmed_run_id').references(() => importRuns.id),
}, t => [
  uniqueIndex('submissions_idempotency_key_unique').on(t.idempotencyKey),
  // A supplier can have only one PENDING submission per item and effective date.
  uniqueIndex('submissions_one_pending').on(t.supplierLifnr, t.item, t.effectiveDate).where(sql`status = 'pending'`),
  index('submissions_supplier_idx').on(t.supplierLifnr, t.submittedAt),
  index('submissions_item_idx').on(t.item, t.supplierLifnr, t.status),
  index('submissions_export_idx').on(t.exportedBatchId).where(sql`exported_batch_id is not null`),
  check('submissions_currency_check', sql`${t.currency} in ('MYR', 'USD', 'EUR', 'CNY')`),
  check('submissions_price_unit_check', sql`${t.priceUnit} in (1, 100, 1000)`),
  check('submissions_price_check', sql`${t.price} > 0`),
  check('submissions_reason_check', sql`char_length(${t.reason}) between 10 and 500`),
])
export type Submission = typeof submissions.$inferSelect

// A file of approved prices for the item manager to enter in SAP (ME11/ME12). The exact bytes are
// kept so a re-download is identical (same SHA-256). Rows are never changed or deleted (migration 0004).
export const sapExportBatches = pgTable('sap_export_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  rowCount: integer('row_count').notNull(),
  fileSha256: text('file_sha256').notNull(),
  fileName: text('file_name').notNull(),
  content: text('content').notNull(),
})
export type SapExportBatch = typeof sapExportBatches.$inferSelect

// Simulated email outbox: what would be emailed is written here instead. Never holds a secret.
export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  toRole: userRole('to_role'),
  toUserId: uuid('to_user_id').references(() => users.id),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, t => [
  check('notifications_recipient_check', sql`${t.toRole} is not null or ${t.toUserId} is not null`),
  index('notifications_role_idx').on(t.toRole, t.createdAt),
  index('notifications_user_idx').on(t.toUserId, t.createdAt),
])
export type Notification = typeof notifications.$inferSelect

// Who has read which notification (a role notification goes to everyone with that role, so the
// read state is per person, not on the notification).
export const notificationReads = pgTable('notification_reads', {
  notificationId: uuid('notification_id').notNull().references(() => notifications.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.notificationId, t.userId] })])

// ---------------------------------------------------------------------------
// Legacy mirror: a read-only copy of the SAP exports and company Excel files.
// Every import replaces these tables in one transaction (see server/import/run-import.ts).
// No foreign keys between mirror tables on purpose: an item or supplier that SAP does not
// know must still be imported (and flagged), never rejected.
// ---------------------------------------------------------------------------

export const importRuns = pgTable('import_runs', {
  id: serial('id').primaryKey(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  status: text('status', { enum: ['running', 'succeeded', 'failed'] }).notNull(),
  exportsDir: text('exports_dir').notNull(),
  companyDir: text('company_dir').notNull(),
  // SAP costing date found in the costed BOM export header.
  costingDate: day('costing_date'),
  // { "exports/SE16_LFA1.txt": "<sha256>", ... } for every file read.
  fileHashes: jsonb('file_hashes').$type<Record<string, string>>().notNull().default({}),
  rowCounts: jsonb('row_counts').$type<Record<string, number>>().notNull().default({}),
  issueCounts: jsonb('issue_counts').$type<Record<string, number>>().notNull().default({}),
  error: text('error'),
})

// LFA1. Suppliers found only in Excel get a synthetic key "NEW0000001"... and known_in_sap = false.
export const vendors = pgTable('vendors', {
  lifnr: text('lifnr').primaryKey(),
  name: text('name').notNull(),
  country: text('country'),
  city: text('city'),
  defaultCurrency: text('default_currency'),
  knownInSap: boolean('known_in_sap').notNull(),
})

// MARA. matnr is the 6-digit code (SAP's 18-digit number without leading zeros).
export const materials = pgTable('materials', {
  matnr: text('matnr').primaryKey(),
  type: text('type').notNull(), // ROH / VERP / FERT
  group: text('material_group').notNull(),
  description: text('description').notNull(),
  uom: text('uom').notNull(),
})

export const bomLines = pgTable('bom_lines', {
  product: text('product').notNull(),
  position: text('position').notNull(),
  component: text('component').notNull(),
  qty: qty('qty').notNull(),
  uom: text('uom').notNull(),
  validFrom: day('valid_from'),
  sourceLine: integer('source_line').notNull(),
}, t => [primaryKey({ columns: [t.product, t.position] })])

export const sapCostedLines = pgTable('sap_costed_lines', {
  product: text('product').notNull(),
  position: text('position').notNull(),
  component: text('component').notNull(),
  qty: qty('qty').notNull(),
  unitCost: price('unit_cost').notNull(),
  value: price('value').notNull(),
  currency: text('currency').notNull(),
  sourceLine: integer('source_line').notNull(),
}, t => [primaryKey({ columns: [t.product, t.position] })])

export const sapCostedTotals = pgTable('sap_costed_totals', {
  product: text('product').primaryKey(),
  materialCost: price('material_cost').notNull(),
  currency: text('currency').notNull(),
  costingDate: day('costing_date'),
  sourceLine: integer('source_line').notNull(),
})

export const priceConditions = pgTable('price_conditions', {
  id: serial('id').primaryKey(),
  vendor: text('vendor').notNull(),
  material: text('material').notNull(),
  validFrom: day('valid_from').notNull(),
  validTo: day('valid_to').notNull(),
  currency: text('currency').notNull(),
  priceUnit: integer('price_unit').notNull(), // 1, 100 or 1000
  uom: text('uom').notNull(),
  sapPrice2dp: price('sap_price_2dp').notNull(),
  // The price SAP actually costs with (4 decimals). See data-notes.md section 3.3.
  fullPrice: price('full_price').notNull(),
  fullPriceSource: text('full_price_source', { enum: ['excel', 'sap'] }).notNull(),
  sourceFile: text('source_file').notNull(),
  sourceLine: integer('source_line').notNull(),
}, t => [uniqueIndex('price_conditions_key').on(t.vendor, t.material, t.validFrom)])

export const fxRates = pgTable('fx_rates', {
  fromCurrency: text('from_currency').notNull(),
  toCurrency: text('to_currency').notNull(),
  validFrom: day('valid_from').notNull(),
  rate: rate('rate').notNull(),
  rateType: text('rate_type').notNull(),
  sourceLine: integer('source_line').notNull(),
}, t => [primaryKey({ columns: [t.fromCurrency, t.toCurrency, t.validFrom, t.rateType] })])

export const priceListRows = pgTable('price_list_rows', {
  id: serial('id').primaryKey(),
  item: text('item').notNull(),
  supplierNameRaw: text('supplier_name_raw').notNull(),
  vendorLifnr: text('vendor_lifnr'), // null = supplier SAP does not know
  originRaw: text('origin_raw'),
  isFixedSupplier: boolean('is_fixed_supplier').notNull(),
  effectiveDate: day('effective_date'), // null only if the cell could not be read (flagged)
  currency: text('currency'),
  priceUnit: integer('price_unit'),
  priceUnitSource: text('price_unit_source', { enum: ['excel', 'sap', 'none'] }).notNull(),
  price: price('price'),
  oldPrice: price('old_price'),
  remarkRaw: text('remark_raw'), // exactly as typed, never cleaned
  remarkQuality: text('remark_quality', { enum: ['ok', 'blank', 'vague', 'doubtful'] }).notNull(),
  isPendingReply: boolean('is_pending_reply').notNull(),
  receivedDate: day('received_date'),
  sourceFile: text('source_file').notNull(),
  sourceSheet: text('source_sheet').notNull(),
  sourceRow: integer('source_row').notNull(),
  layout: text('layout', { enum: ['A', 'B', 'C', 'D'] }).notNull(),
})

export const oldBomHeaders = pgTable('old_bom_headers', {
  product: text('product').primaryKey(),
  fiscalYear: integer('fiscal_year').notNull(),
  costingDate: day('costing_date').notNull(),
  totalMaterialCost: price('total_material_cost').notNull(),
  labour: price('labour').notNull(),
  overhead: price('overhead').notNull(),
  totalProductCost: price('total_product_cost').notNull(),
  sourceFile: text('source_file').notNull(),
})

export const oldBomLines = pgTable('old_bom_lines', {
  product: text('product').notNull(),
  position: text('position').notNull(),
  component: text('component').notNull(),
  qty: qty('qty').notNull(),
  uom: text('uom').notNull(),
  unitCostAvg: price('unit_cost_avg').notNull(),
  extCost: price('ext_cost').notNull(),
  sourceFile: text('source_file').notNull(),
  sourceSheet: text('source_sheet').notNull(),
  sourceRow: integer('source_row').notNull(),
}, t => [primaryKey({ columns: [t.product, t.position] })])

export const oldBomSupplierPrices = pgTable('old_bom_supplier_prices', {
  id: serial('id').primaryKey(),
  product: text('product').notNull(),
  component: text('component').notNull(),
  supplierNameRaw: text('supplier_name_raw').notNull(),
  vendorLifnr: text('vendor_lifnr'),
  currency: text('currency').notNull(),
  price: price('price').notNull(),
  priceUnit: integer('price_unit').notNull(),
  myrPerUnit: price('myr_per_unit').notNull(),
  sourceFile: text('source_file').notNull(),
  sourceRow: integer('source_row').notNull(),
})

export const importIssueType = [
  'unknown_supplier',
  'excel_sap_price_mismatch',
  'excel_change_not_in_sap',
  'unknown_item',
  'pending_reply',
  'unparseable_value',
  'remark_contradicts_change',
  'sap_not_updated',
] as const
export type ImportIssueType = (typeof importIssueType)[number]

export const importIssues = pgTable('import_issues', {
  id: serial('id').primaryKey(),
  runId: integer('run_id').notNull().references(() => importRuns.id),
  type: text('type', { enum: importIssueType }).notNull(),
  severity: text('severity', { enum: ['info', 'warning', 'error'] }).notNull(),
  item: text('item'),
  vendor: text('vendor'),
  message: text('message').notNull(),
  sourceFile: text('source_file'),
  sourceSheet: text('source_sheet'),
  sourceRow: integer('source_row'),
  // For sap_not_updated: the approved submission that SAP does not show yet.
  submissionId: uuid('submission_id'),
}, t => [index('import_issues_run_idx').on(t.runId, t.type)])

// ---------------------------------------------------------------------------
// AI calls (PR-12, PR-15): one row per explain request, whatever happened (ok, verify_failed,
// timeout, error, rate_limited, cost_cap, cache_hit). Used for the daily cost cap (sum of cost_usd
// per Malaysia day), the per-user rate limit and the answer cache (a verified answer is reused for
// the same evidence_hash + warnings + prompt version + model). Never holds a key, an email or a
// password; user_id is only for the rate limit and is NOT copied to logs/ai-calls.jsonl.
// Append-only: a trigger (migration 0005) refuses UPDATE, DELETE and TRUNCATE.
// ---------------------------------------------------------------------------

export const aiCallStatus = ['ok', 'verify_failed', 'timeout', 'error', 'rate_limited', 'cost_cap', 'cache_hit'] as const

export const aiCalls = pgTable('ai_calls', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  day: day('day').notNull(), // Malaysia date of the call (the cost cap is per Malaysia day)
  requestId: text('request_id').notNull(),
  userId: uuid('user_id').references(() => users.id), // null for the command-line smoke test
  userRole: text('user_role').notNull(),
  product: text('product').notNull(),
  comparison: text('comparison').notNull(),
  promptVersion: text('prompt_version').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costUsd: numeric('cost_usd', { precision: 14, scale: 8 }).notNull().default('0'),
  latencyMs: integer('latency_ms').notNull(),
  status: text('status', { enum: aiCallStatus }).notNull(),
  problems: jsonb('problems').notNull().default([]),
  evidenceHash: text('evidence_hash').notNull(),
  warningsHash: text('warnings_hash').notNull(),
  input: jsonb('input').notNull(), // the evidence and warnings exactly as given to the AI
  output: jsonb('output'), // the verified answer, or the last rejected one
  attempts: jsonb('attempts').notNull().default([]), // every AI call: output, problems, tokens, latency
}, t => [
  index('ai_calls_cache_idx').on(t.evidenceHash, t.warningsHash, t.promptVersion, t.model, t.status),
  index('ai_calls_user_idx').on(t.userId, t.at),
  index('ai_calls_day_idx').on(t.day),
  check('ai_calls_status_check', sql`${t.status} in ('ok', 'verify_failed', 'timeout', 'error', 'rate_limited', 'cost_cap', 'cache_hit')`),
  check('ai_calls_tokens_check', sql`${t.inputTokens} >= 0 and ${t.outputTokens} >= 0 and ${t.costUsd} >= 0`),
])
export type AiCall = typeof aiCalls.$inferSelect
