// Reads and validates a JSON body with a zod schema. On failure: 400 with a plain-language
// message (the first problem) and every field's message in data.fieldErrors for the form.
import { createError, readBody, type H3Event } from 'h3'
import type { z } from 'zod'

export async function parseBody<S extends z.ZodType>(event: H3Event, schema: S): Promise<z.infer<S>> {
  const body = await readBody(event).catch(() => undefined)
  const result = schema.safeParse(body ?? {})
  if (result.success) return result.data
  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_'
    fieldErrors[key] ??= issue.message
  }
  throw createError({
    statusCode: 400,
    statusMessage: 'Bad Request',
    message: result.error.issues[0]?.message ?? 'The form has errors.',
    data: { fieldErrors },
  })
}
