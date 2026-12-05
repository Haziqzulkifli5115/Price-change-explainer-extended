// Reads and validates the query string with a zod schema; 400 with a plain message on failure.
import { createError, getQuery, type H3Event } from 'h3'
import type { z } from 'zod'

export function parseQuery<S extends z.ZodType>(event: H3Event, schema: S): z.infer<S> {
  const result = schema.safeParse(getQuery(event))
  if (result.success) return result.data
  throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: result.error.issues[0]?.message ?? 'The filter is not valid.' })
}
