import type { ImportIssueType } from '../db/schema'

/** A problem found while reading the files. Becomes a row in import_issues. */
export interface Issue {
  type: ImportIssueType
  severity: 'info' | 'warning' | 'error'
  item?: string | null
  vendor?: string | null
  message: string
  sourceFile?: string | null
  sourceSheet?: string | null
  sourceRow?: number | null
}
