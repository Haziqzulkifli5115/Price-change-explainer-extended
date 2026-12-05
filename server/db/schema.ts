import { boolean, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  table => [uniqueIndex('users_email_unique').on(table.email)],
)

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert
