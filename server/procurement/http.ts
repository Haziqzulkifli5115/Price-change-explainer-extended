// Small HTTP helpers shared by the procurement routes.
import { createError, getRouterParam, type H3Event } from 'h3'
import { PRODUCT_CODE } from '../../shared/procurement'
import { NoImportError } from './data'

/** The :code route parameter, 400 unless it is a 6-digit product code. */
export function productCode(event: H3Event): string {
  const code = getRouterParam(event, 'code') ?? ''
  if (!PRODUCT_CODE.test(code)) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: 'The product code must be 6 digits.' })
  return code
}

export function productNotFound(code: string): never {
  throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Product ${code} was not found.` })
}

export function comparisonUnavailable(reason: string | null): never {
  throw createError({ statusCode: 422, statusMessage: 'Unprocessable Entity', message: `This comparison could not be calculated: ${reason ?? 'unknown reason'}.` })
}

/** 503 with a plain message when no import has run yet. */
export async function noImport<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (err) {
    if (err instanceof NoImportError) throw createError({ statusCode: 503, statusMessage: 'Service Unavailable', message: err.message })
    throw err
  }
}
