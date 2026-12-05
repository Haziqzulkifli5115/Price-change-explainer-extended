// Validation rules shared by the server (the authority) and the pages (for early, friendly
// messages). zod schemas; the server always re-validates.
import { z } from 'zod'

export const ROLES = ['supplier', 'item_manager', 'procurement', 'admin'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  supplier: 'Supplier',
  item_manager: 'Item manager',
  procurement: 'Procurement',
  admin: 'Administrator',
}

/** Where each role lands after signing in (and the only page section it may open). */
export const ROLE_HOME: Record<Role, string> = {
  supplier: '/supplier',
  item_manager: '/review',
  procurement: '/procurement',
  admin: '/admin/users',
}

export const PASSWORD_MIN = 12
// argon2 is deliberately slow; an upper bound stops someone posting megabytes as a "password".
export const PASSWORD_MAX = 256

const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.').max(254))

/** Plain-language reason a password is not acceptable, or null when it is fine. */
export function passwordProblem(password: string, emailAddress: string): string | null {
  if (password.length < PASSWORD_MIN) return `The password must be at least ${PASSWORD_MIN} characters long.`
  if (password.length > PASSWORD_MAX) return `The password must be at most ${PASSWORD_MAX} characters long.`
  if (password.trim().toLowerCase() === emailAddress.trim().toLowerCase()) return 'The password must not be the same as the email address.'
  return null
}

export const loginSchema = z.object({
  email,
  // No length rules at sign-in (an old password must still work); only a sane upper bound.
  password: z.string().min(1, 'Enter your password.').max(PASSWORD_MAX),
})

export const lifnrSchema = z.string().trim().regex(/^\d{10}$/, 'Choose the supplier (10-digit SAP vendor number).')

export const createUserSchema = z.object({
  displayName: z.string().trim().min(1, 'Enter the name.').max(120),
  email,
  role: z.enum(ROLES, { message: 'Choose a role.' }),
  supplierLifnr: lifnrSchema.nullish(),
  password: z.string(),
}).superRefine((v, ctx) => {
  const problem = passwordProblem(v.password, v.email)
  if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem })
  if (v.role === 'supplier' && !v.supplierLifnr) ctx.addIssue({ code: 'custom', path: ['supplierLifnr'], message: 'A supplier account needs its supplier (SAP vendor).' })
  if (v.role !== 'supplier' && v.supplierLifnr) ctx.addIssue({ code: 'custom', path: ['supplierLifnr'], message: 'Only supplier accounts are linked to a supplier.' })
})
export type CreateUserInput = z.infer<typeof createUserSchema>

export const resetPasswordSchema = z.object({ password: z.string() })

export const reasonSchema = z.object({ reason: z.string().trim().max(500).optional() })
