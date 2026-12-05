// Turns a failed $fetch into a plain-language message (the server's message when it sent one).
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const e = err as { data?: { message?: string }, statusCode?: number, status?: number }
  const status = e?.statusCode ?? e?.status
  if (e?.data?.message) return e.data.message
  if (status === 401) return 'Your session has ended. Please sign in again.'
  if (status === 403) return 'Your account does not have access to this.'
  if (!status) return 'The server could not be reached. Check your connection and try again.'
  return fallback
}

/** Field messages sent by the server for a form (data.fieldErrors), if any. */
export function apiFieldErrors(err: unknown): Record<string, string> {
  return (err as { data?: { data?: { fieldErrors?: Record<string, string> } } })?.data?.data?.fieldErrors ?? {}
}
